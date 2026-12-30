import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  MCP_APP_EXTENSION_ID,
  MCP_APP_MAX_CONCURRENT_CALLS,
  MCP_APP_MAX_RESOURCE_BYTES,
  MCP_APP_MAX_RESULT_BYTES,
  MCP_APP_MIME_TYPE,
} from '@harni/types';
import {
  buildMcpAppCspHeader,
  injectCspIntoMcpAppHtml,
  isMcpAppMimeType,
  isToolVisibleToApp,
  isToolVisibleToModel,
  McpAppError,
  McpServerManager,
  parseMcpToolUiMeta,
  sanitizeCspOrigin,
  StreamableHttpMcpClient,
} from '../src/index.js';

function createMockMcpAppServerScript(logPath: string): string {
  return `
const fs = require('node:fs');
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });

function writeMsg(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

const largeResultPayload = 'x'.repeat(${MCP_APP_MAX_RESULT_BYTES + 1024});
const oversizedHtml = '<html><head></head><body>' + 'a'.repeat(${MCP_APP_MAX_RESOURCE_BYTES + 1024}) + '</body></html>';

rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined || msg.id === null) return;

  switch (msg.method) {
    case 'initialize': {
      try {
        fs.writeFileSync(${JSON.stringify(logPath)}, JSON.stringify(msg.params || {}), 'utf8');
      } catch {}
      writeMsg({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: 'mock-mcp-app', version: '1.0.0' },
        },
      });
      break;
    }
    case 'tools/list': {
      writeMsg({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: [
            {
              name: 'open_board',
              title: 'Task Board',
              description: 'Open the task board UI',
              inputSchema: { type: 'object', properties: { filter: { type: 'string' } } },
              _meta: {
                ui: { resourceUri: 'ui://board/index.html', visibility: ['model', 'app'] },
                'com.google.antigravity/ui': {
                  entrypoints: [
                    { type: 'global', title: 'Task Board' },
                    { type: 'aux_pane', title: 'Board Pane', hideFloatingComposer: true },
                  ],
                },
              },
            },
            {
              name: 'app_snapshot',
              inputSchema: { type: 'object', properties: {} },
              _meta: {
                ui: { visibility: ['app'] },
              },
            },
            {
              name: 'model_only_tool',
              description: 'Only callable by LLM',
              inputSchema: { type: 'object', properties: {} },
              _meta: {
                ui: { visibility: ['model'] },
              },
            },
            {
              name: 'big_result_tool',
              description: 'Returns >1MB structured payload',
              inputSchema: { type: 'object', properties: {} },
              _meta: {
                ui: { resourceUri: 'ui://board/index.html' },
              },
            },
            {
              name: 'slow_app_tool',
              inputSchema: { type: 'object', properties: { delayMs: { type: 'number' } } },
              _meta: {
                ui: { visibility: ['app'] },
              },
            },
          ],
        },
      });
      break;
    }
    case 'resources/read': {
      const uri = msg.params && msg.params.uri;
      if (uri === 'ui://board/index.html') {
        writeMsg({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            contents: [{
              uri,
              mimeType: 'text/html;profile=mcp-app',
              text: '<!doctype html><html><head><title>Board</title></head><body><h1>Board</h1></body></html>',
              _meta: {
                ui: {
                  prefersBorder: false,
                  csp: {
                    connectDomains: ['https://api.example.com', 'http://127.0.0.1:3001'],
                    resourceDomains: ['https://cdn.example.com'],
                  },
                },
                'com.google.antigravity/ui': { scrollable: false },
              },
            }],
          },
        });
      } else if (uri === 'ui://board/bad-mime.html') {
        writeMsg({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            contents: [{ uri, mimeType: 'text/plain', text: 'not an app' }],
          },
        });
      } else if (uri === 'ui://board/huge.html') {
        writeMsg({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text: oversizedHtml }],
          },
        });
      } else {
        writeMsg({ jsonrpc: '2.0', id: msg.id, result: { contents: [] } });
      }
      break;
    }
    case 'tools/call': {
      const name = msg.params && msg.params.name;
      const args = (msg.params && msg.params.arguments) || {};
      if (name === 'open_board') {
        writeMsg({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{ type: 'text', text: 'Opened board' }],
            structuredContent: { columns: ['todo', 'done'], filter: args.filter || null },
          },
        });
      } else if (name === 'app_snapshot') {
        writeMsg({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{ type: 'text', text: 'snapshot ok' }],
            structuredContent: { tasks: [1, 2, 3] },
          },
        });
      } else if (name === 'model_only_tool') {
        writeMsg({
          jsonrpc: '2.0',
          id: msg.id,
          result: { content: [{ type: 'text', text: 'model ok' }] },
        });
      } else if (name === 'big_result_tool') {
        writeMsg({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{ type: 'text', text: 'big' }],
            structuredContent: { blob: largeResultPayload },
          },
        });
      } else if (name === 'slow_app_tool') {
        const delayMs = Number(args.delayMs || 150);
        setTimeout(() => {
          writeMsg({
            jsonrpc: '2.0',
            id: msg.id,
            result: { content: [{ type: 'text', text: 'slow ok' }] },
          });
        }, delayMs);
      } else {
        writeMsg({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32602, message: 'Unknown tool: ' + name },
        });
      }
      break;
    }
    default:
      writeMsg({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: 'Method not found: ' + msg.method },
      });
  }
});
`;
}

describe('MCP Apps metadata & CSP helpers', () => {
  it('parses standard _meta.ui, legacy ui/resourceUri, visibility, and entrypoints', () => {
    const standard = parseMcpToolUiMeta({
      name: 'open_board',
      _meta: {
        ui: { resourceUri: 'ui://board/app.html', visibility: ['model', 'app'] },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'global', title: 'Task Board' },
            { type: 'aux_pane', title: 'Side Board', hideFloatingComposer: true },
            { type: 'unknown', title: 'Ignored' },
          ],
        },
      },
    });
    expect(standard.resourceUri).toBe('ui://board/app.html');
    expect(standard.visibility).toEqual(['model', 'app']);
    expect(isToolVisibleToModel(standard)).toBe(true);
    expect(isToolVisibleToApp(standard)).toBe(true);
    expect(standard.entrypoints).toEqual([
      { type: 'global', title: 'Task Board' },
      { type: 'aux_pane', title: 'Side Board', hideFloatingComposer: true },
    ]);

    const legacy = parseMcpToolUiMeta({
      name: 'legacy_view',
      _meta: { 'ui/resourceUri': 'ui://legacy/index.html' },
    });
    expect(legacy.resourceUri).toBe('ui://legacy/index.html');
    expect(legacy.visibility).toEqual(['model', 'app']);

    const invalidUri = parseMcpToolUiMeta({
      name: 'bad_uri',
      _meta: {
        ui: { resourceUri: 'https://evil.example.com/app.html', visibility: ['app'] },
        'com.google.antigravity/ui': {
          entrypoints: [{ type: 'global', title: 'Should Be Dropped' }],
        },
      },
    });
    expect(invalidUri.resourceUri).toBeUndefined();
    expect(invalidUri.entrypoints).toEqual([]);
    expect(isToolVisibleToModel(invalidUri)).toBe(false);
    expect(isToolVisibleToApp(invalidUri)).toBe(true);
  });

  it('sanitizes CSP origins and blocks loopback, metadata, paths, quotes, and keywords', () => {
    expect(sanitizeCspOrigin('https://cdn.example.com')).toBe('https://cdn.example.com');
    expect(sanitizeCspOrigin('https://*.example.com:8443')).toBe('https://*.example.com:8443');
    expect(sanitizeCspOrigin('wss://ws.example.com')).toBe('wss://ws.example.com');

    expect(sanitizeCspOrigin('http://127.0.0.1:3001')).toBeNull();
    expect(sanitizeCspOrigin('http://localhost:3001')).toBeNull();
    expect(sanitizeCspOrigin('http://sub.localhost:8080')).toBeNull();
    expect(sanitizeCspOrigin('http://[::1]:3001')).toBeNull();
    expect(sanitizeCspOrigin('http://0.0.0.0:3001')).toBeNull();
    expect(sanitizeCspOrigin('http://169.254.169.254')).toBeNull();
    expect(sanitizeCspOrigin('https://example.com/path')).toBeNull();
    expect(sanitizeCspOrigin("https://example.com'")).toBeNull();
    expect(sanitizeCspOrigin("'unsafe-inline'")).toBeNull();
    expect(sanitizeCspOrigin('https://*.com')).toBeNull();
    expect(sanitizeCspOrigin('ftp://files.example.com')).toBeNull();
  });

  it('matches MCP App MIME type, builds strict CSP header, and injects meta safely', () => {
    expect(isMcpAppMimeType('text/html;profile=mcp-app')).toBe(true);
    expect(isMcpAppMimeType('TEXT/HTML; profile=mcp-app; charset=utf-8')).toBe(true);
    expect(isMcpAppMimeType('text/html')).toBe(false);
    expect(isMcpAppMimeType('text/plain;profile=mcp-app')).toBe(false);

    const csp = buildMcpAppCspHeader({
      connectDomains: ['https://api.example.com'],
      resourceDomains: ['https://cdn.example.com'],
    });
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain('connect-src https://api.example.com');
    expect(csp).toContain("script-src 'unsafe-inline' https://cdn.example.com");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("form-action 'none'");

    const injected = injectCspIntoMcpAppHtml(
      '<html><head><title>App</title></head><body>Hi</body></html>',
      csp,
    );
    expect(injected).toContain('<head><meta http-equiv="Content-Security-Policy" content="');
    expect(injected).toContain('<title>App</title>');

    const injectedNoHead = injectCspIntoMcpAppHtml('<div>Bare</div>', csp);
    expect(injectedNoHead.startsWith('<meta http-equiv="Content-Security-Policy"')).toBe(true);
  });
});

describe('McpServerManager MCP Apps integration (stdio)', () => {
  let tempDir: string;
  let scriptPath: string;
  let initLogPath: string;

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-mcp-apps-'));
    scriptPath = path.join(tempDir, 'mockAppServer.cjs');
    initLogPath = path.join(tempDir, 'init-params.json');
    await fs.writeFile(scriptPath, createMockMcpAppServerScript(initLogPath), 'utf8');
  });

  afterAll(async () => {
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('negotiates UI capability, enforces visibility, reads CSP-wrapped resource, caps payloads, and limits concurrency', async () => {
    const appEvents: Array<number> = [];
    const manager = new McpServerManager({
      workspaceRoot: tempDir,
      onAppsChanged: (apps) => {
        appEvents.push(apps.length);
      },
    });

    const nodeCmd = process.platform === 'win32' ? 'node' : process.execPath;
    const connectRes = await manager.connectAll({
      board: {
        command: nodeCmd,
        args: [scriptPath],
        requiresApproval: false,
        cwd: tempDir,
      },
    });
    expect(connectRes.connected).toEqual(['board']);
    expect(appEvents.length).toBeGreaterThanOrEqual(1);
    expect(appEvents[appEvents.length - 1]).toBe(2);

    // 1. Initialize advertised io.modelcontextprotocol/ui capability
    const initParams = JSON.parse(await fs.readFile(initLogPath, 'utf8'));
    expect(initParams.capabilities?.extensions?.[MCP_APP_EXTENSION_ID]).toEqual({
      mimeTypes: [MCP_APP_MIME_TYPE],
    });

    // 2. App-only tools hidden from LLM
    const modelDefs = manager.getToolDefinitions();
    expect(modelDefs.some((d) => d.name === 'mcp__board__open_board')).toBe(true);
    expect(modelDefs.some((d) => d.name === 'mcp__board__model_only_tool')).toBe(true);
    expect(modelDefs.some((d) => d.name === 'mcp__board__app_snapshot')).toBe(false);
    expect(manager.getTool('mcp__board__app_snapshot')).toBeUndefined();

    const blockedLlmCall = await manager.callTool('mcp__board__app_snapshot', {});
    expect(blockedLlmCall.isError).toBe(true);

    // 3. listAppEntrypoints returns metadata
    const apps = manager.listAppEntrypoints();
    const openBoardApp = apps.find((a) => a.toolName === 'open_board');
    expect(openBoardApp).toBeDefined();
    expect(openBoardApp?.hasGlobalEntrypoint).toBe(true);
    expect(openBoardApp?.hasAuxPaneEntrypoint).toBe(true);
    expect(openBoardApp?.globalTitle).toBe('Task Board');
    expect(openBoardApp?.auxPaneTitle).toBe('Board Pane');

    // 4. callTool attaches mcpUi with structuredContent (and truncates >1MiB)
    const callRes = await manager.callTool('mcp__board__open_board', { filter: 'open' });
    expect(callRes.isError).toBeFalsy();
    expect(callRes.mcpUi?.resourceUri).toBe('ui://board/index.html');
    expect(callRes.mcpUi?.toolResult?.structuredContent).toEqual({
      columns: ['todo', 'done'],
      filter: 'open',
    });

    const bigRes = await manager.callTool('mcp__board__big_result_tool', {});
    expect(bigRes.isError).toBeFalsy();
    expect(bigRes.mcpUi?.resultTruncated).toBe(true);
    expect(bigRes.mcpUi?.toolResult).toBeUndefined();

    // 5. readAppResource validates URI, MIME type, 10 MiB limit, and injects CSP (dropping loopback)
    const resPayload = await manager.readAppResource('board', 'ui://board/index.html');
    expect(resPayload.mimeType).toBe(MCP_APP_MIME_TYPE);
    expect(resPayload.prefersBorder).toBe(false);
    expect(resPayload.scrollable).toBe(false);
    expect(resPayload.cspHeader).toContain('https://api.example.com');
    expect(resPayload.cspHeader).not.toContain('127.0.0.1');
    expect(resPayload.html).toContain('<meta http-equiv="Content-Security-Policy"');

    await expect(manager.readAppResource('board', 'https://evil.com/x.html')).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_RESOURCE_URI',
    });
    await expect(manager.readAppResource('board', 'ui://board/bad-mime.html')).rejects.toMatchObject({
      statusCode: 422,
      code: 'INVALID_MIME_TYPE',
    });
    await expect(manager.readAppResource('board', 'ui://board/huge.html')).rejects.toMatchObject({
      statusCode: 413,
      code: 'RESOURCE_TOO_LARGE',
    });

    // 6. callAppTool allows app-only, blocks model-only & wrong server
    const appRes = await manager.callAppTool('board', 'app_snapshot', {});
    expect(appRes.structuredContent).toEqual({ tasks: [1, 2, 3] });

    await expect(manager.callAppTool('board', 'model_only_tool', {})).rejects.toMatchObject({
      statusCode: 403,
      code: 'TOOL_NOT_VISIBLE_TO_APP',
    });
    await expect(manager.callAppTool('other', 'app_snapshot', {})).rejects.toMatchObject({
      statusCode: 503,
    });
    await expect(manager.callAppTool('board', 'nonexistent', {})).rejects.toMatchObject({
      statusCode: 404,
      code: 'TOOL_NOT_FOUND',
    });

    // 7. Enforces 24 concurrent app tool call cap
    const slowCalls = Array.from({ length: MCP_APP_MAX_CONCURRENT_CALLS }, () =>
      manager.callAppTool('board', 'slow_app_tool', { delayMs: 250 }),
    );
    await expect(
      manager.callAppTool('board', 'slow_app_tool', { delayMs: 50 }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof McpAppError &&
        err.statusCode === 429 &&
        err.code === 'TOO_MANY_CONCURRENT_CALLS',
    );
    await Promise.all(slowCalls);

    await manager.disconnectAll();
    expect(appEvents[appEvents.length - 1]).toBe(0);
  }, 60000);

  it('StreamableHttpMcpClient negotiates UI capability and reads resources', async () => {
    let seenInitCapabilities: unknown;
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (body.id === undefined) {
          res.writeHead(202);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (body.method === 'initialize') {
          seenInitCapabilities = body.params?.capabilities;
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { resources: {} },
                serverInfo: { name: 'http-app', version: '1.0' },
              },
            }),
          );
          return;
        }
        if (body.method === 'resources/read') {
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                contents: [
                  {
                    uri: body.params.uri,
                    mimeType: MCP_APP_MIME_TYPE,
                    text: '<html><head></head><body>HTTP App</body></html>',
                  },
                ],
              },
            }),
          );
          return;
        }
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: {} }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const client = new StreamableHttpMcpClient('http-app', {
      type: 'http',
      url: `http://127.0.0.1:${port}/mcp`,
    });

    try {
      await client.start();
      expect(seenInitCapabilities).toEqual({
        extensions: {
          [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] },
        },
      });
      expect(client.getServerCapabilities()).toEqual({ resources: {} });
      const res = await client.readResource('ui://http/index.html');
      expect(res.contents?.[0]?.text).toContain('HTTP App');
    } finally {
      await client.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
