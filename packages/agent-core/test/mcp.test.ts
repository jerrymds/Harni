import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpClient, McpServerManager, AgentCoreEngine, buildWindowsMcpSpawnSpec } from '../src/index.js';

describe('MCP Client & Server Manager', () => {
  const tempTestDir = path.resolve('temp_test_mcp_workspace');
  const mockMcpServerPath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    'mockMcpServer.js',
  );
  const nodeCmd = process.platform === 'win32' ? 'node' : process.execPath;
  const mockServerConfig = (name: string) => ({
    command: nodeCmd,
    args: [mockMcpServerPath],
    requiresApproval: false,
    cwd: tempTestDir,
  });

  beforeAll(async () => {
    await fs.mkdir(tempTestDir, { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tempTestDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('connects to McpClient, discovers tools and executes tool call', async () => {
    const mcpClient = new McpClient('mock-unit', mockServerConfig('mock-unit'));
    await mcpClient.start();
    expect(mcpClient.isRunning).toBe(true);

    const mcpTools = await mcpClient.listTools();
    expect(mcpTools.some((t) => t.name === 'add')).toBe(true);
    expect(mcpTools.some((t) => t.name === 'echo')).toBe(true);

    const sumResult = await mcpClient.callTool('add', { a: 2, b: 3 });
    const sumOutput = sumResult.content?.[0]?.text?.trim();
    expect(sumOutput).toBe('5');

    await mcpClient.stop();
    expect(mcpClient.isRunning).toBe(false);
  });

  it('round-trips >100KB multibyte UTF-8 payloads without 64KB truncation', async () => {
    const mcpClient = new McpClient('mock-large', mockServerConfig('mock-large'));
    await mcpClient.start();
    try {
      const largeText = '繁中測試-ABC-123-'.repeat(8500);
      expect(Buffer.byteLength(largeText, 'utf8')).toBeGreaterThan(100_000);
      const echoResult = await mcpClient.callTool('echo', { text: largeText });
      expect(echoResult.content?.[0]?.text).toBe(largeText);
    } finally {
      await mcpClient.stop();
    }
  }, 60000);

  it('aggregates multiple servers with prefixed tools in McpServerManager', async () => {
    const manager = new McpServerManager({ workspaceRoot: tempTestDir });
    const connectResult = await manager.connectAll({
      calculator: mockServerConfig('calculator'),
      textutils: mockServerConfig('textutils'),
    });
    expect(connectResult.connected.length).toBe(2);

    const managerDefs = manager.getToolDefinitions();
    expect(managerDefs.some((d) => d.name === 'mcp__calculator__add')).toBe(true);
    expect(managerDefs.some((d) => d.name === 'mcp__textutils__echo')).toBe(true);
    expect(managerDefs.every((d) => d.requiresApproval === false)).toBe(true);

    const aggregatedCall = await manager.callTool('mcp__calculator__add', { a: 10, b: 32 });
    expect(aggregatedCall.isError).toBeFalsy();
    expect(String(aggregatedCall.output).trim()).toBe('42');

    expect(manager.getStatus().length).toBe(2);
    expect(manager.getStatus().every((s) => s.status === 'connected')).toBe(true);

    await manager.disconnectAll();
    expect(manager.getStatus().length).toBe(0);
  });

  it('injects MCP tools into AgentCoreEngine and handles lifecycle', async () => {
    const mcpEngine = new AgentCoreEngine({
      workspaceRoot: tempTestDir,
      mcpEnabled: true,
      mcpServers: {
        calculator: mockServerConfig('calculator'),
      },
    });

    const engineResult = await mcpEngine.initializeMcp();
    expect(engineResult.connected.length).toBe(1);

    const engineDefs = mcpEngine.getMcpManager().getToolDefinitions();
    expect(engineDefs.some((d) => d.name.startsWith('mcp__calculator__'))).toBe(true);
    expect(mcpEngine.getMcpManager().getTool('mcp__calculator__add')).toBeDefined();

    const engineCall = await mcpEngine.getMcpManager().callTool('mcp__calculator__add', { a: 1, b: 1 });
    expect(engineCall.isError).toBeFalsy();
    expect(String(engineCall.output).trim()).toBe('2');

    await mcpEngine.dispose();
    expect(mcpEngine.getMcpManager().getStatus().length).toBe(0);
  });

  it('buildWindowsMcpSpawnSpec safely escapes .cmd args, handles .ps1, and rejects control chars', () => {
    expect(() =>
      buildWindowsMcpSpawnSpec('npx\nwhoami', ['-y'], {}, { platform: 'win32' }),
    ).toThrow(/control|NUL\/CR\/LF/i);
    expect(() =>
      buildWindowsMcpSpawnSpec('node', ['ok', 'bad\rarg'], {}, { platform: 'win32' }),
    ).toThrow(/NUL\/CR\/LF/i);

    const psSpec = buildWindowsMcpSpawnSpec('C:\\tools\\server.ps1', ['a b'], {}, { platform: 'win32' });
    expect(psSpec.command).toBe('powershell.exe');
    expect(psSpec.args).toEqual(['-NoProfile', '-NonInteractive', '-File', 'C:\\tools\\server.ps1', 'a b']);
    expect(psSpec.windowsVerbatimArguments).toBe(false);

    const cmdSpec = buildWindowsMcpSpawnSpec(
      'C:\\tools\\my server.cmd',
      ['a&echo PWNED', 'b|calc', '%USERNAME%', 'x^y'],
      { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
      { platform: 'win32' },
    );
    expect(cmdSpec.command).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(cmdSpec.windowsVerbatimArguments).toBe(true);
    expect(cmdSpec.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(cmdSpec.args[3]).toContain('^^&');
    expect(cmdSpec.args[3]).toContain('^^|');
    expect(cmdSpec.args[3]).toContain('^^^%'.replace('\\', ''));

    const posixSpec = buildWindowsMcpSpawnSpec('npx', ['-y', 'pkg'], {}, { platform: 'linux' });
    expect(posixSpec).toEqual({ command: 'npx', args: ['-y', 'pkg'], windowsVerbatimArguments: false });
  });

  it('rejects oversized Content-Length frames and stops client cleanly instead of discarding until newline', async () => {
    const mcpClient = new McpClient('mock-oversized-cl', mockServerConfig('mock-oversized-cl'));
    await mcpClient.start();
    const listPromise = mcpClient.listTools();
    mcpClient['onStdout']('Content-Length: 999999999\r\n\r\n{"no":"newline"}');
    await expect(listPromise).rejects.toThrow(/exceeds/i);
    expect(mcpClient['discardingOversizedLine']).toBe(false);
    await mcpClient.stop();
  });

  it('strips host secrets from stdio MCP child env while preserving explicit config.env and rejecting control chars in ComSpec', async () => {
    const os = await import('node:os');
    const envDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-mcp-env-'));
    const envScript = path.join(envDir, 'dump-env.js');
    const prevAuth = process.env.AUTH_TOKEN;
    const prevAnthropic = process.env.ANTHROPIC_API_KEY;
    process.env.AUTH_TOKEN = 'host-auth-token';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-host-secret';

    await fs.writeFile(
      envScript,
      `
      const fs = require('node:fs');
      const path = require('node:path');
      const readline = require('node:readline');
      const rl = readline.createInterface({ input: process.stdin });
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          fs.writeFileSync(path.join(${JSON.stringify(envDir)}, 'env-out.json'), JSON.stringify({
            hasAuthToken: 'AUTH_TOKEN' in process.env,
            hasAnthropicKey: 'ANTHROPIC_API_KEY' in process.env,
            explicitKey: process.env.CUSTOM_MCP_FLAG || null,
          }), 'utf8');
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'env-test', version: '1.0' } } }) + '\\n');
        }
      });
      `,
      'utf-8',
    );

    const client = new McpClient('env-test', {
      command: process.execPath,
      args: [envScript],
      env: { CUSTOM_MCP_FLAG: 'allowed-value' },
    });

    try {
      await client.start();
      const dumped = JSON.parse(await fs.readFile(path.join(envDir, 'env-out.json'), 'utf-8'));
      expect(dumped).toEqual({
        hasAuthToken: false,
        hasAnthropicKey: false,
        explicitKey: 'allowed-value',
      });
      expect(() =>
        buildWindowsMcpSpawnSpec(
          'C:\\tools\\server.cmd',
          [],
          { ComSpec: 'cmd.exe\nwhoami' },
          { platform: 'win32' },
        ),
      ).toThrow(/NUL\/CR\/LF/i);
    } finally {
      await client.stop();
      if (prevAuth === undefined) delete process.env.AUTH_TOKEN;
      else process.env.AUTH_TOKEN = prevAuth;
      if (prevAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevAnthropic;
      await fs.rm(envDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
    }
  });
});
