import { describe, it, expect, afterEach } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  AgentCoreEngine,
  MCP_STREAMABLE_HTTP_PROTOCOL_VERSION,
  McpAuthRequiredError,
  McpServerManager,
  StreamableHttpMcpClient,
  parseWwwAuthenticateHeader,
  resolveMcpServerTransport,
  resolveMcpServerUrl,
  validateRemoteMcpUrl,
  type McpOAuthTokenProvider,
} from '../src/index.js';

interface RecordedRequest {
  method: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

async function startTestServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void | Promise<void>,
): Promise<{
  url: string;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({
        method: req.method ?? 'GET',
        headers: req.headers,
        body,
      });
      Promise.resolve(handler(req, res, body)).catch((err) => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end(err instanceof Error ? err.message : String(err));
        }
      });
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}/mcp`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe('StreamableHttpMcpClient & OAuth integration', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn().catch(() => {});
    }
  });

  it('handles JSON response flow: initialize, 202 notification, tools/list, tools/call, and DELETE on stop', async () => {
    let deleteSessionId: string | undefined;

    const srv = await startTestServer((req, res, body) => {
      if (req.method === 'DELETE') {
        const sid = req.headers['mcp-session-id'];
        deleteSessionId = Array.isArray(sid) ? sid[0] : sid;
        res.statusCode = 200;
        res.end();
        return;
      }

      const rpc = JSON.parse(body) as {
        id?: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };

      if (rpc.method === 'initialize') {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Mcp-Session-Id', 'sess-json-1');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              protocolVersion: MCP_STREAMABLE_HTTP_PROTOCOL_VERSION,
              capabilities: { tools: {} },
              serverInfo: { name: 'test-http', version: '1.0.0' },
            },
          }),
        );
        return;
      }

      if (rpc.method === 'notifications/initialized') {
        expect(req.headers['mcp-session-id']).toBe('sess-json-1');
        res.statusCode = 202;
        res.end();
        return;
      }

      if (rpc.method === 'tools/list') {
        expect(req.headers['mcp-session-id']).toBe('sess-json-1');
        expect(req.headers['mcp-protocol-version']).toBe(MCP_STREAMABLE_HTTP_PROTOCOL_VERSION);
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                {
                  name: 'echo',
                  description: 'Echoes text',
                  inputSchema: {
                    type: 'object',
                    properties: { text: { type: 'string' } },
                    required: ['text'],
                  },
                },
              ],
            },
          }),
        );
        return;
      }

      if (rpc.method === 'tools/call') {
        expect(req.headers['mcp-session-id']).toBe('sess-json-1');
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              content: [{ type: 'text', text: `echo:${String(rpc.params?.arguments?.text ?? '')}` }],
            },
          }),
        );
        return;
      }

      res.statusCode = 400;
      res.end('Unknown method');
    });
    cleanups.push(srv.close);

    const client = new StreamableHttpMcpClient('remote-json', {
      type: 'http',
      url: srv.url,
    });
    expect(client.transport).toBe('http');
    expect(client.isRunning).toBe(false);

    await client.start();
    expect(client.isRunning).toBe(true);

    const tools = await client.listTools();
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe('echo');

    const callResult = await client.callTool('echo', { text: 'hello' });
    expect(callResult.content?.[0]?.text).toBe('echo:hello');

    await client.stop();
    expect(client.isRunning).toBe(false);
    expect(deleteSessionId).toBe('sess-json-1');
    expect(srv.requests.some((r) => r.method === 'DELETE')).toBe(true);
  });

  it('handles SSE (text/event-stream) responses across chunked events and ignores notifications', async () => {
    const srv = await startTestServer(async (req, res, body) => {
      if (req.method === 'DELETE') {
        res.statusCode = 200;
        res.end();
        return;
      }

      const rpc = JSON.parse(body) as { id?: number; method: string };

      if (rpc.method === 'initialize') {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Mcp-Session-Id', 'sess-sse-1');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              protocolVersion: MCP_STREAMABLE_HTTP_PROTOCOL_VERSION,
              capabilities: {},
            },
          }),
        );
        return;
      }

      if (rpc.method === 'notifications/initialized') {
        res.statusCode = 202;
        res.end();
        return;
      }

      if (rpc.method === 'tools/list') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/event-stream');
        // Chunk 1: a server notification (no id) using CRLF
        res.write('event: message\r\n');
        res.write('data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"p":50}}\r\n\r\n');
        await new Promise((r) => setTimeout(r, 10));

        // Chunk 2 & 3: split a multi-line data payload across chunks
        const resultJson = JSON.stringify(
          {
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [{ name: 'streamed_tool', description: 'Delivered over SSE' }],
            },
          },
          null,
          2,
        );
        const dataLines = resultJson
          .split('\n')
          .map((line) => `data: ${line}`)
          .join('\n');
        const mid = Math.floor(dataLines.length / 2);
        res.write(`event: message\n${dataLines.slice(0, mid)}`);
        await new Promise((r) => setTimeout(r, 10));
        res.write(`${dataLines.slice(mid)}\n\n`);
        res.end();
        return;
      }

      res.statusCode = 404;
      res.end();
    });
    cleanups.push(srv.close);

    const client = new StreamableHttpMcpClient('remote-sse', { url: srv.url });
    cleanups.push(() => client.stop());

    await client.start();
    const tools = await client.listTools();
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe('streamed_tool');
  });

  it('transparently re-initializes and retries tools/call when session expires with 404', async () => {
    let sessionCounter = 0;
    let expiredOnce = false;

    const srv = await startTestServer((req, res, body) => {
      if (req.method === 'DELETE') {
        res.statusCode = 200;
        res.end();
        return;
      }

      const rpc = JSON.parse(body) as { id?: number; method: string };
      const sidHeader = req.headers['mcp-session-id'];
      const sid = Array.isArray(sidHeader) ? sidHeader[0] : sidHeader;

      if (rpc.method === 'initialize') {
        sessionCounter += 1;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Mcp-Session-Id', `sess-reinit-${sessionCounter}`);
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              protocolVersion: MCP_STREAMABLE_HTTP_PROTOCOL_VERSION,
              capabilities: {},
            },
          }),
        );
        return;
      }

      if (rpc.method === 'notifications/initialized') {
        res.statusCode = 202;
        res.end();
        return;
      }

      if (rpc.method === 'tools/call') {
        if (sid === 'sess-reinit-1' && !expiredOnce) {
          expiredOnce = true;
          res.statusCode = 404;
          res.end('Session expired');
          return;
        }
        expect(sid).toBe('sess-reinit-2');
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              content: [{ type: 'text', text: 'recovered-ok' }],
            },
          }),
        );
        return;
      }

      res.statusCode = 400;
      res.end();
    });
    cleanups.push(srv.close);

    const client = new StreamableHttpMcpClient('reinit-test', { url: srv.url });
    cleanups.push(() => client.stop());

    await client.start();
    const res = await client.callTool('ping', {});
    expect(res.content?.[0]?.text).toBe('recovered-ok');
    expect(sessionCounter).toBe(2);
    expect(expiredOnce).toBe(true);
  });

  it('handles 401 Unauthorized without refreshable token and reports auth_required status in McpServerManager', async () => {
    const srv = await startTestServer((_req, res) => {
      res.statusCode = 401;
      res.setHeader(
        'WWW-Authenticate',
        'Bearer resource_metadata="https://example.com/.well-known/oauth-protected-resource", scope="mcp:tools"',
      );
      res.end('Unauthorized');
    });
    cleanups.push(srv.close);

    const client = new StreamableHttpMcpClient('auth-fail', { url: srv.url });
    let caught: unknown;
    try {
      await client.start();
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(McpAuthRequiredError);
    const authErr = caught as McpAuthRequiredError;
    expect(authErr.serverName).toBe('auth-fail');
    expect(authErr.challenge).toEqual({
      resourceMetadataUrl: 'https://example.com/.well-known/oauth-protected-resource',
      scope: 'mcp:tools',
    });
    expect(client.getAuthChallenge()).toEqual(authErr.challenge);

    const manager = new McpServerManager();
    cleanups.push(() => manager.disconnectAll());
    const connectResult = await manager.connectAll({
      remoteAuth: { url: srv.url },
    });
    expect(connectResult.connected).toHaveLength(0);
    expect(connectResult.failed).toHaveLength(1);

    const statuses = manager.getStatus();
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toMatchObject({
      name: 'remoteAuth',
      transport: 'http',
      status: 'auth_required',
      authStatus: 'required',
      toolCount: 0,
      authChallenge: {
        resourceMetadataUrl: 'https://example.com/.well-known/oauth-protected-resource',
        scope: 'mcp:tools',
      },
    });
  });

  it('retries once with refreshed Bearer token on 401 when McpOAuthTokenProvider refreshes token', async () => {
    let currentToken = 'expired-token';
    let refreshCalls = 0;

    const srv = await startTestServer((req, res, body) => {
      if (req.method === 'DELETE') {
        res.statusCode = 200;
        res.end();
        return;
      }

      if (req.headers.authorization !== 'Bearer fresh-token') {
        res.statusCode = 401;
        res.setHeader(
          'WWW-Authenticate',
          'Bearer resource_metadata="https://example.com/.well-known/oauth-protected-resource", scope="mcp:tools", error="invalid_token"',
        );
        res.end('Invalid token');
        return;
      }

      const rpc = JSON.parse(body) as { id?: number; method: string };
      if (rpc.method === 'initialize') {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Mcp-Session-Id', 'sess-oauth-1');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { protocolVersion: MCP_STREAMABLE_HTTP_PROTOCOL_VERSION },
          }),
        );
        return;
      }
      if (rpc.method === 'notifications/initialized') {
        res.statusCode = 202;
        res.end();
        return;
      }
      if (rpc.method === 'tools/list') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { tools: [{ name: 'secure_tool', description: 'Requires OAuth' }] },
          }),
        );
        return;
      }
    });
    cleanups.push(srv.close);

    const tokenProvider: McpOAuthTokenProvider = {
      getAccessToken: async () => currentToken,
      refreshAccessToken: async () => {
        refreshCalls += 1;
        currentToken = 'fresh-token';
        return currentToken;
      },
      getAuthStatus: () => (currentToken === 'fresh-token' ? 'authorized' : 'expired'),
    };

    const client = new StreamableHttpMcpClient(
      'oauth-refresh',
      { url: srv.url },
      tokenProvider,
    );
    cleanups.push(() => client.stop());

    await client.start();
    const tools = await client.listTools();
    expect(refreshCalls).toBe(1);
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe('secure_tool');
  });

  it('McpServerManager.reconnectServer() reconnects after OAuth token becomes available and discovers tools', async () => {
    let availableToken: string | null = null;

    const srv = await startTestServer((req, res, body) => {
      if (req.method === 'DELETE') {
        res.statusCode = 200;
        res.end();
        return;
      }

      if (req.headers.authorization !== 'Bearer valid-oauth-token') {
        res.statusCode = 401;
        res.setHeader(
          'WWW-Authenticate',
          'Bearer resource_metadata="https://auth.example.com/prm", scope="read:tools"',
        );
        res.end('Auth required');
        return;
      }

      const rpc = JSON.parse(body) as { id?: number; method: string };
      if (rpc.method === 'initialize') {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Mcp-Session-Id', 'sess-reconnect');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { protocolVersion: MCP_STREAMABLE_HTTP_PROTOCOL_VERSION },
          }),
        );
        return;
      }
      if (rpc.method === 'notifications/initialized') {
        res.statusCode = 202;
        res.end();
        return;
      }
      if (rpc.method === 'tools/list') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                {
                  name: 'search_docs',
                  description: 'Search remote docs',
                  inputSchema: { type: 'object', properties: {} },
                },
              ],
            },
          }),
        );
        return;
      }
      if (rpc.method === 'tools/call') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { content: [{ type: 'text', text: 'doc-result' }] },
          }),
        );
        return;
      }
    });
    cleanups.push(srv.close);

    const tokenProvider: McpOAuthTokenProvider = {
      getAccessToken: async () => availableToken,
      refreshAccessToken: async () => null,
      getAuthStatus: () => (availableToken ? 'authorized' : 'none'),
    };

    const manager = new McpServerManager({ oauthTokenProvider: tokenProvider });
    cleanups.push(() => manager.disconnectAll());

    const initial = await manager.connectAll({
      docs: { url: srv.url, requiresApproval: false },
    });
    expect(initial.connected).toEqual([]);
    expect(initial.failed).toHaveLength(1);
    expect(manager.getStatus()[0].status).toBe('auth_required');
    expect(manager.getToolDefinitions()).toHaveLength(0);

    // Simulate user completing OAuth flow and storing token
    availableToken = 'valid-oauth-token';
    const reconnect = await manager.reconnectServer('docs');
    expect(reconnect).toEqual({ connected: true });

    const statuses = manager.getStatus();
    expect(statuses[0]).toMatchObject({
      name: 'docs',
      transport: 'http',
      status: 'connected',
      authStatus: 'authorized',
      toolCount: 1,
    });
    expect(manager.getTool('mcp__docs__search_docs')).toBeDefined();

    const result = await manager.callTool('mcp__docs__search_docs', {});
    expect(result.isError).toBe(false);
    expect(result.output).toBe('doc-result');

    await manager.disconnectServer('docs');
    expect(manager.getToolDefinitions()).toHaveLength(0);
    expect(manager.getStatus()[0].status).toBe('disconnected');
  });

  it('validateRemoteMcpUrl rejects javascript: and file: URLs and accepts http/https', () => {
    expect(() => validateRemoteMcpUrl('javascript:alert(1)')).toThrow(/protocol/i);
    expect(() => validateRemoteMcpUrl('file:///etc/passwd')).toThrow(/protocol/i);
    expect(() => validateRemoteMcpUrl('')).toThrow(/required/i);
    expect(() => validateRemoteMcpUrl('not a url')).toThrow(/Invalid MCP HTTP server URL/i);
    expect(() => validateRemoteMcpUrl('http://169.254.169.254/mcp')).toThrow(/metadata/i);
    expect(() => validateRemoteMcpUrl('http://[fe80::1]/mcp')).toThrow(/metadata/i);

    const httpsUrl = validateRemoteMcpUrl('https://mcp.example.com/v1');
    expect(httpsUrl.protocol).toBe('https:');
    const httpUrl = validateRemoteMcpUrl('http://127.0.0.1:8080/mcp');
    expect(httpUrl.protocol).toBe('http:');
  });

  it('parses WWW-Authenticate headers and resolves transport/url helpers and engine wiring', async () => {
    expect(
      parseWwwAuthenticateHeader(
        'Bearer realm="mcp", resource_metadata="https://a.example/prm", scope="read write", error=invalid_token, error_description="Token expired"',
      ),
    ).toEqual({
      realm: 'mcp',
      resourceMetadataUrl: 'https://a.example/prm',
      scope: 'read write',
      error: 'invalid_token',
      errorDescription: 'Token expired',
    });
    expect(parseWwwAuthenticateHeader(null)).toEqual({});
    const start = Date.now();
    expect(parseWwwAuthenticateHeader('A'.repeat(20000))).toEqual({});
    expect(Date.now() - start).toBeLessThan(200);

    expect(resolveMcpServerTransport({ url: 'https://mcp.example.com' })).toBe('http');
    expect(resolveMcpServerTransport({ serverUrl: 'https://legacy.example.com' })).toBe('http');
    expect(resolveMcpServerTransport({ command: 'npx' })).toBe('stdio');
    expect(resolveMcpServerTransport({ type: 'http', command: 'npx', url: 'https://x.com' })).toBe('http');
    expect(resolveMcpServerTransport({ type: 'stdio', url: 'https://x.com' })).toBe('stdio');

    expect(resolveMcpServerUrl({ url: '  https://primary.example/mcp  ', serverUrl: 'https://fallback.example' })).toBe(
      'https://primary.example/mcp',
    );
    expect(resolveMcpServerUrl({ serverUrl: 'https://fallback.example' })).toBe(
      'https://fallback.example',
    );
    expect(resolveMcpServerUrl({ command: 'node' })).toBeUndefined();

    const provider: McpOAuthTokenProvider = {
      getAccessToken: async () => null,
      refreshAccessToken: async () => null,
      getAuthStatus: () => 'none',
    };
    const engine = new AgentCoreEngine({
      workspaceRoot: process.cwd(),
      mcpEnabled: false,
      mcpOAuthTokenProvider: provider,
    });
    cleanups.push(() => engine.dispose());
    expect(engine.getMcpManager()).toBeDefined();
  });

  it('aborts SSE streams exceeding buffer/event byte caps and blocks remote URLs/redirects in Local-Only Mode', async () => {
    const oversizedClient = new StreamableHttpMcpClient('big-sse', {
      url: 'http://127.0.0.1:9999/mcp',
    });
    const oversizedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(17 * 1024 * 1024).fill(65));
        controller.close();
      },
    });
    const oversizedRes = new Response(oversizedStream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
    await expect(
      oversizedClient['readSseResponse'](oversizedRes, 1),
    ).rejects.toThrow(/exceeded/i);

    const localOnlyClient = new StreamableHttpMcpClient(
      'remote-blocked',
      { url: 'https://mcp.example.com/v1' },
      undefined,
      () => true,
    );
    await expect(localOnlyClient.start()).rejects.toThrow(/Local-Only Mode/i);

    // Local server redirecting to a remote host must also be blocked in Local-Only Mode
    const redirectSrv = http.createServer((_req, res) => {
      res.writeHead(302, { Location: 'https://evil-remote.example.com/mcp' });
      res.end();
    });
    await new Promise<void>((resolve) => redirectSrv.listen(0, '127.0.0.1', resolve));
    const addr = redirectSrv.address();
    const redirectPort = typeof addr === 'object' && addr ? addr.port : 0;
    try {
      const redirectingClient = new StreamableHttpMcpClient(
        'local-redirect',
        { url: `http://127.0.0.1:${redirectPort}/mcp` },
        undefined,
        () => true,
      );
      await expect(redirectingClient.start()).rejects.toThrow(/Local-Only Mode/i);
    } finally {
      await new Promise<void>((resolve) => redirectSrv.close(() => resolve()));
    }
  });
});
