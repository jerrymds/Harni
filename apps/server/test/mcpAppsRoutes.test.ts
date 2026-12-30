import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { WebSocket } from 'ws';
import type { McpAppDescriptor, McpAppResourcePayload, ServerMessage } from '@harni/types';
import { createApp } from '../src/server.js';

function createRouteMockMcpServer(): string {
  return `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
const writeMsg = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');

rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined || msg.id === null) return;

  if (msg.method === 'initialize') {
    writeMsg({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'board-route-mock', version: '1.0.0' },
      },
    });
  } else if (msg.method === 'tools/list') {
    writeMsg({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [
          {
            name: 'open_task_board',
            title: 'Task Board',
            description: 'Open board',
            inputSchema: { type: 'object', properties: {} },
            _meta: {
              ui: { resourceUri: 'ui://board/index.html', visibility: ['model', 'app'] },
              'com.google.antigravity/ui': {
                entrypoints: [
                  { type: 'global', title: 'Task Board' },
                  { type: 'aux_pane', title: 'Task Board' },
                ],
              },
            },
          },
          {
            name: 'app_get_board_snapshot',
            inputSchema: { type: 'object', properties: {} },
            _meta: { ui: { visibility: ['app'] } },
          },
          {
            name: 'model_only_action',
            description: 'Hidden from app',
            inputSchema: { type: 'object', properties: {} },
            _meta: { ui: { visibility: ['model'] } },
          },
        ],
      },
    });
  } else if (msg.method === 'resources/read') {
    writeMsg({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        contents: [
          {
            uri: msg.params.uri,
            mimeType: 'text/html;profile=mcp-app',
            text: '<html><head></head><body><div>Kanban</div></body></html>',
          },
        ],
      },
    });
  } else if (msg.method === 'tools/call') {
    writeMsg({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { tool: msg.params.name, ok: true },
      },
    });
  } else {
    writeMsg({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
  }
});
`;
}

describe('MCP Apps HTTP routes and WS broadcasts', () => {
  const authToken = 'mcp-apps-test-token';
  let tempDir: string;
  let dbPath: string;
  let scriptPath: string;
  let app: ReturnType<typeof createApp>;
  let port: number;

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-server-mcp-apps-'));
    dbPath = path.join(tempDir, 'test.db');
    scriptPath = path.join(tempDir, 'mock-board.cjs');
    await fs.writeFile(scriptPath, createRouteMockMcpServer(), 'utf8');

    app = createApp({
      port: 0,
      workspaceRoot: tempDir,
      dbPath,
      authToken,
    });
    port = await app.start();
  }, 60000);

  afterAll(async () => {
    if (app) await app.stop();
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('lists apps, broadcasts mcp:apps:updated over WS, serves CSP-wrapped HTML, and proxies app tool calls', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(authToken)}`);
    const receivedMessages: ServerMessage[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    ws.on('message', (raw) => {
      receivedMessages.push(JSON.parse(raw.toString()) as ServerMessage);
    });

    try {
      const nodeCmd = process.platform === 'win32' ? 'node' : process.execPath;
      await app.engine.updateMcpServers({
        mcpEnabled: true,
        mcpServers: {
          'agent-board': {
            command: nodeCmd,
            args: [scriptPath],
            requiresApproval: false,
            cwd: tempDir,
          },
        },
        workspaceRoot: tempDir,
      });

      await vi.waitFor(() => {
        const evt = receivedMessages.find((m) => m.type === 'mcp:apps:updated');
        expect(evt).toBeDefined();
        if (evt?.type === 'mcp:apps:updated') {
          expect(evt.payload.apps.length).toBe(1);
          expect(evt.payload.apps[0]?.serverName).toBe('agent-board');
        }
      });

      // GET /api/mcp/apps
      const listRes = await fetch(`http://127.0.0.1:${port}/api/mcp/apps`, {
        headers: { 'X-Auth-Token': authToken },
      });
      expect(listRes.status).toBe(200);
      const listData = (await listRes.json()) as { apps: McpAppDescriptor[] };
      expect(listData.apps).toHaveLength(1);
      expect(listData.apps[0]?.id).toBe('agent-board:open_task_board');

      // GET /api/mcp/apps/:serverName/resource (valid)
      const resOk = await fetch(
        `http://127.0.0.1:${port}/api/mcp/apps/agent-board/resource?uri=${encodeURIComponent('ui://board/index.html')}`,
        { headers: { 'X-Auth-Token': authToken } },
      );
      expect(resOk.status).toBe(200);
      const payload = (await resOk.json()) as McpAppResourcePayload;
      expect(payload.html).toContain('<meta http-equiv="Content-Security-Policy"');
      expect(payload.html).toContain('Kanban');

      // GET /api/mcp/apps/:serverName/resource (non-ui:// -> 400)
      const resBad = await fetch(
        `http://127.0.0.1:${port}/api/mcp/apps/agent-board/resource?uri=${encodeURIComponent('https://evil.com/app.html')}`,
        { headers: { 'X-Auth-Token': authToken } },
      );
      expect(resBad.status).toBe(400);

      // POST /api/mcp/apps/:serverName/tools/call (valid app-only tool)
      const callOk = await fetch(`http://127.0.0.1:${port}/api/mcp/apps/agent-board/tools/call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Auth-Token': authToken },
        body: JSON.stringify({ name: 'app_get_board_snapshot', arguments: {} }),
      });
      expect(callOk.status).toBe(200);
      const callData = (await callOk.json()) as { result: { structuredContent: { tool: string; ok: boolean } } };
      expect(callData.result.structuredContent).toEqual({
        tool: 'app_get_board_snapshot',
        ok: true,
      });

      // POST invalid body -> 400
      const callBad = await fetch(`http://127.0.0.1:${port}/api/mcp/apps/agent-board/tools/call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Auth-Token': authToken },
        body: JSON.stringify({ name: '', arguments: [] }),
      });
      expect(callBad.status).toBe(400);

      // POST model-only tool -> 403
      const callForbidden = await fetch(
        `http://127.0.0.1:${port}/api/mcp/apps/agent-board/tools/call`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Auth-Token': authToken },
          body: JSON.stringify({ name: 'model_only_action', arguments: {} }),
        },
      );
      expect(callForbidden.status).toBe(403);

      // POST unknown tool -> 404
      const callMissing = await fetch(
        `http://127.0.0.1:${port}/api/mcp/apps/agent-board/tools/call`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Auth-Token': authToken },
          body: JSON.stringify({ name: 'missing_tool', arguments: {} }),
        },
      );
      expect(callMissing.status).toBe(404);
    } finally {
      ws.close();
      await app.engine.updateMcpServers({ mcpEnabled: false, mcpServers: {} });
    }
  }, 60000);
});
