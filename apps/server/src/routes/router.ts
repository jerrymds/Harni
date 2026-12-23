import type * as http from 'node:http';
import type { RequestContext, RouteHandler, ServerContext } from '../types/server.js';
import { extractAuthTokenFromRequest, timingSafeCompare } from '../utils/security.js';
import { sendJsonResponse, setCorsHeaders } from '../utils/http.js';
import { resolveRequestLocale, st } from '../i18n/index.js';

interface RouteDefinition {
  method: string;
  pattern: RegExp;
  paramNames: string[];
  handler: RouteHandler;
}

export class Router {
  private routes: RouteDefinition[] = [];

  public add(method: string, path: string, handler: RouteHandler): void {
    const paramNames: string[] = [];
    const regexSource = path.replace(
      /:([a-zA-Z0-9_]+)|[.*+?^${}()|[\]\\/]/g,
      (token, paramName: string | undefined) => {
        if (paramName !== undefined) {
          paramNames.push(paramName);
          return '([^/]+)';
        }
        return `\\${token}`;
      },
    );

    const pattern = new RegExp(`^${regexSource}$`);
    this.routes.push({
      method: method.toUpperCase(),
      pattern,
      paramNames,
      handler,
    });
  }

  public get(path: string, handler: RouteHandler): void {
    this.add('GET', path, handler);
  }

  public post(path: string, handler: RouteHandler): void {
    this.add('POST', path, handler);
  }

  public put(path: string, handler: RouteHandler): void {
    this.add('PUT', path, handler);
  }

  public patch(path: string, handler: RouteHandler): void {
    this.add('PATCH', path, handler);
  }

  public delete(path: string, handler: RouteHandler): void {
    this.add('DELETE', path, handler);
  }

  public async handle(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    ctx: ServerContext,
    onNotFound?: () => Promise<boolean>,
  ): Promise<boolean> {
    // 1. Enable CORS headers for validated origins
    setCorsHeaders(res, req);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return true;
    }

    let url: URL;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      const fallbackLocale = resolveRequestLocale(req, null, ctx.dbService);
      sendJsonResponse(res, 400, { error: st(fallbackLocale, 'http.invalidRequestUrl') });
      return true;
    }
    const locale = resolveRequestLocale(req, url, ctx.dbService);
    const method = (req.method || 'GET').toUpperCase();

    // 2. Public OAuth redirect callbacks from 3rd-party auth providers (Google / MCP OAuth browser redirects)
    const isPublicOAuthCallback =
      (url.pathname === '/auth/google/callback' ||
        url.pathname === '/api/auth/google/callback' ||
        url.pathname === '/api/mcp/oauth/callback') &&
      req.method === 'GET';

    // 3. When authToken is configured, enforce authentication for all protected /api/* and /auth/* routes
    if (ctx.authToken && !isPublicOAuthCallback) {
      const isProtected = url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/');
      if (isProtected) {
        const providedToken = extractAuthTokenFromRequest(req, url);
        if (!providedToken || !timingSafeCompare(providedToken, ctx.authToken)) {
          sendJsonResponse(res, 401, {
            error: st(locale, 'http.unauthorized'),
            code: 'UNAUTHORIZED',
          });
          return true;
        }
      }
    }

    // 4. Match and dispatch to route
    for (const route of this.routes) {
      if (route.method !== method && route.method !== 'ALL') {
        continue;
      }
      const match = url.pathname.match(route.pattern);
      if (match) {
        const params: Record<string, string> = {};
        try {
          route.paramNames.forEach((name, index) => {
            params[name] = decodeURIComponent(match[index + 1] || '');
          });
        } catch {
          sendJsonResponse(res, 400, { error: st(locale, 'http.invalidRouteParam') });
          return true;
        }

        const rc: RequestContext = {
          req,
          res,
          url,
          params,
          ctx,
          locale,
        };

        try {
          await route.handler(rc);
        } catch (err: unknown) {
          if (!res.headersSent && !res.writableEnded) {
            const errorMsg = err instanceof Error ? err.message : String(err);
            sendJsonResponse(res, 500, { error: errorMsg });
          }
        }
        return true;
      }
    }

    // 5. No route matched
    if (onNotFound) {
      return onNotFound();
    }
    if (!res.headersSent && !res.writableEnded) {
      sendJsonResponse(res, 404, { error: st(locale, 'http.notFound') });
    }
    return false;
  }
}
