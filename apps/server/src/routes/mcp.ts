import type * as http from 'node:http';
import { isLocalUrl } from '@harni/types';
import {
  McpAppError,
  resolveMcpServerTransport,
  resolveMcpServerUrl,
  type McpServerConfig,
} from '@harni/agent-core';
import type { Router } from './router.js';
import type { DBService } from '../services/dbService.js';
import { resolveOAuthOpenerOrigin } from '../services/googleAuthPage.js';
import { renderCallbackPage } from '../services/mcpOAuthService.js';
import { readJsonBody, sendJsonError, sendJsonResponse } from '../utils/http.js';
import { st } from '../i18n/index.js';

const LOCAL_HOST_PATTERN = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

function resolveSafeMcpOAuthRedirectUri(req: http.IncomingMessage): string {
  if (process.env.MCP_OAUTH_REDIRECT_URI?.trim()) {
    return process.env.MCP_OAUTH_REDIRECT_URI.trim();
  }
  const hostHeader = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
  if (hostHeader && LOCAL_HOST_PATTERN.test(hostHeader)) {
    return `http://${hostHeader}/api/mcp/oauth/callback`;
  }
  const extra = [
    process.env.HARNI_ALLOWED_ORIGINS,
    process.env.GOOGLE_OAUTH_ALLOWED_ORIGINS,
    process.env.MCP_OAUTH_ALLOWED_ORIGINS,
  ]
    .filter(Boolean)
    .join(',');
  if (hostHeader && extra) {
    for (const origin of extra
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)) {
      try {
        const parsed = new URL(origin);
        if (parsed.host.toLowerCase() === hostHeader.toLowerCase()) {
          return `${parsed.protocol}//${parsed.host}/api/mcp/oauth/callback`;
        }
      } catch {
        // Ignore malformed configured origin
      }
    }
  }
  return 'http://127.0.0.1:3001/api/mcp/oauth/callback';
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function loadMcpServerConfig(dbService: DBService, serverName: string): McpServerConfig | null {
  const raw = dbService.getSetting('mcp_config');
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return null;
    const serversMap = isPlainRecord(parsed.mcpServers) ? parsed.mcpServers : parsed;
    const entry = serversMap[serverName];
    return isPlainRecord(entry) ? (entry as McpServerConfig) : null;
  } catch {
    return null;
  }
}

export function registerMcpRoutes(router: Router): void {
  // GET /api/mcp/status - Get current MCP status, active servers, and discovered tools
  router.get('/api/mcp/status', ({ res, ctx, locale }) => {
    try {
      const mcpManager = ctx.engine.getMcpManager();
      const mcpEnabledSetting = ctx.dbService.getSetting('mcp_enabled');
      const isEnabled = mcpEnabledSetting === 'true';

      const servers = mcpManager.getStatus();
      const tools = mcpManager.getToolDefinitions();
      const apps = mcpManager.listAppEntrypoints();

      sendJsonResponse(res, 200, {
        enabled: isEnabled,
        servers,
        tools,
        apps,
      });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, { enabled: false, servers: [], tools: [] }, locale);
    }
  });

  // POST /api/mcp/restart - Force reconnect / reload all configured MCP servers
  router.post('/api/mcp/restart', async ({ res, ctx, locale }) => {
    try {
      const mcpEnabledSetting = ctx.dbService.getSetting('mcp_enabled');
      const mcpConfigSetting = ctx.dbService.getSetting('mcp_config');
      const isEnabled = mcpEnabledSetting === 'true';

      let mcpServers: Record<string, McpServerConfig> = {};
      if (mcpConfigSetting) {
        try {
          const parsed = JSON.parse(mcpConfigSetting);
          if (parsed && typeof parsed === 'object') {
            mcpServers = parsed.mcpServers || parsed;
          }
        } catch (e) {
          console.warn('[MCP Route] Failed to parse mcp_config:', e);
        }
      }

      const result = await ctx.engine.updateMcpServers({
        mcpEnabled: isEnabled,
        mcpServers,
        workspaceRoot: ctx.workspaceRoot,
      });

      const mcpManager = ctx.engine.getMcpManager();
      sendJsonResponse(res, 200, {
        success: true,
        connected: result.connected,
        failed: result.failed,
        statuses: mcpManager.getStatus(),
        tools: mcpManager.getToolDefinitions(),
        apps: mcpManager.listAppEntrypoints(),
      });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, { success: false, connected: [], failed: [] }, locale);
    }
  });

  // GET /api/mcp/apps - List all discovered MCP App entrypoints from connected servers
  router.get('/api/mcp/apps', ({ res, ctx, locale }) => {
    try {
      const apps = ctx.engine.getMcpManager().listAppEntrypoints();
      sendJsonResponse(res, 200, { apps });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, { apps: [] }, locale);
    }
  });

  // GET /api/mcp/apps/:serverName/resource?uri=ui://... - Read and CSP-wrap an MCP App resource
  router.get('/api/mcp/apps/:serverName/resource', async ({ res, url, params, ctx, locale }) => {
    const serverName = params.serverName || '';
    const uri = url.searchParams.get('uri') || '';
    if (!uri.startsWith('ui://')) {
      sendJsonResponse(res, 400, {
        error: st(locale, 'mcp.apps.invalidResourceUri'),
        code: 'INVALID_RESOURCE_URI',
      });
      return;
    }

    try {
      const payload = await ctx.engine.getMcpManager().readAppResource(serverName, uri);
      sendJsonResponse(res, 200, payload);
    } catch (err: unknown) {
      if (err instanceof McpAppError) {
        sendJsonResponse(res, err.statusCode, { error: err.message, code: err.code });
        return;
      }
      sendJsonError(
        res,
        err,
        500,
        { error: st(locale, 'mcp.apps.resourceReadFailed', { serverName, uri }) },
        locale,
      );
    }
  });

  // POST /api/mcp/apps/:serverName/tools/call - Proxy an app-visible tool call strictly to its owning server
  router.post('/api/mcp/apps/:serverName/tools/call', async ({ req, res, params, ctx, locale }) => {
    const serverName = params.serverName || '';
    let body: { name?: unknown; arguments?: unknown } | undefined;
    try {
      body = await readJsonBody<{ name?: unknown; arguments?: unknown }>(req, ctx.readBodyOpts);
    } catch (err: unknown) {
      sendJsonError(res, err, 400, undefined, locale);
      return;
    }

    const toolName = typeof body?.name === 'string' ? body.name.trim() : '';
    const rawArgs = body?.arguments;
    if (!toolName || (rawArgs !== undefined && !isPlainRecord(rawArgs))) {
      sendJsonResponse(res, 400, {
        error: st(locale, 'mcp.apps.invalidToolCallPayload'),
        code: 'INVALID_TOOL_CALL_PAYLOAD',
      });
      return;
    }

    try {
      const result = await ctx.engine
        .getMcpManager()
        .callAppTool(serverName, toolName, (rawArgs as Record<string, unknown>) ?? {});
      sendJsonResponse(res, 200, { result });
    } catch (err: unknown) {
      if (err instanceof McpAppError) {
        sendJsonResponse(res, err.statusCode, { error: err.message, code: err.code });
        return;
      }
      sendJsonError(
        res,
        err,
        500,
        { error: st(locale, 'mcp.apps.toolCallFailed', { serverName, toolName }) },
        locale,
      );
    }
  });

  // GET /api/mcp/oauth/callback - Browser redirect callback from external OAuth authorization server
  router.get('/api/mcp/oauth/callback', async ({ res, url, ctx, locale }) => {
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const error = url.searchParams.get('error');
    const errorDescription = url.searchParams.get('error_description');

    const result = await ctx.mcpOAuthService.handleCallback({
      code,
      state,
      error,
      errorDescription,
    });

    if (result.success) {
      try {
        await ctx.engine.getMcpManager().reconnectServer(result.serverName);
      } catch (reconnectErr) {
        console.warn(`[MCP OAuth] Failed to reconnect server '${result.serverName}':`, reconnectErr);
      }
    }

    ctx.wsHandler.broadcastEvent('oauth:updated', {
      provider: 'mcp',
      success: result.success,
      serverName: result.serverName,
      ...(!result.success
        ? { error: result.invalidState ? st(locale, 'mcp.oauth.invalidState') : result.error }
        : {}),
    });

    const html = renderCallbackPage({
      serverName: result.serverName,
      success: result.success,
      error: result.invalidState ? st(locale, 'mcp.oauth.invalidState') : result.error,
      targetOrigin: result.openerOrigin,
      locale,
    });

    sendJsonResponse(res, result.invalidState ? 400 : 200, html, 'text/html; charset=utf-8');
  });

  // POST /api/mcp/oauth/:serverName/start - Begin OAuth 2.1 + PKCE authorization flow for an HTTP MCP server
  router.post('/api/mcp/oauth/:serverName/start', async ({ req, res, params, ctx, locale }) => {
    try {
      const serverName = params.serverName || '';
      const body = await readJsonBody<{ config?: McpServerConfig }>(req, ctx.readBodyOpts);
      const savedConfig = loadMcpServerConfig(ctx.dbService, serverName);
      const overrideConfig =
        body && isPlainRecord(body.config) ? (body.config as McpServerConfig) : null;
      const serverConfig = overrideConfig ?? savedConfig;

      if (!serverConfig) {
        sendJsonResponse(res, 404, {
          error: st(locale, 'mcp.oauth.serverNotFound', { serverName }),
        });
        return;
      }

      const serverUrl = resolveMcpServerUrl(serverConfig);
      if (resolveMcpServerTransport(serverConfig) !== 'http' || !serverUrl) {
        sendJsonResponse(res, 400, {
          error: st(locale, 'mcp.oauth.notHttpServer', { serverName }),
        });
        return;
      }

      if (ctx.engine.isLocalOnlyMode() && !isLocalUrl(serverUrl)) {
        sendJsonResponse(res, 403, {
          error: st(locale, 'mcp.oauth.localOnlyBlocked', { serverName }),
          code: 'LOCAL_ONLY_MODE_BLOCKED',
        });
        return;
      }

      const openerOrigin = resolveOAuthOpenerOrigin(req.headers.origin, req.headers.referer);
      const redirectUri = resolveSafeMcpOAuthRedirectUri(req);
      const challenge = ctx.engine
        .getMcpManager()
        .getStatus()
        .find((s) => s.name === serverName)?.authChallenge;

      const result = await ctx.mcpOAuthService.startAuthorization({
        serverName,
        serverConfig,
        redirectUri,
        openerOrigin,
        challenge,
      });

      sendJsonResponse(res, 200, result);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // GET /api/mcp/oauth/:serverName/status - Return sanitized OAuth status for an MCP server
  router.get('/api/mcp/oauth/:serverName/status', ({ res, params, ctx, locale }) => {
    try {
      const status = ctx.mcpOAuthService.getStatus(params.serverName || '');
      sendJsonResponse(res, 200, status);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // DELETE /api/mcp/oauth/:serverName - Revoke stored OAuth credentials and disconnect server
  router.delete('/api/mcp/oauth/:serverName', async ({ res, params, ctx, locale }) => {
    try {
      const serverName = params.serverName || '';
      ctx.mcpOAuthService.revoke(serverName);
      await ctx.engine.getMcpManager().disconnectServer(serverName);
      sendJsonResponse(res, 200, { success: true });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });
}
