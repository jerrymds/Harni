import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type {
  IMcpClient,
  McpReadResourceResult,
  McpResourceInfo,
  McpServerConfig,
  McpToolInfo,
  McpToolResult,
  McpTransportType,
} from './mcpTypes.js';
import {
  MCP_CLIENT_CAPABILITIES,
  MCP_CLIENT_NAME,
  MCP_CLIENT_VERSION,
  MCP_PROTOCOL_VERSION,
} from './mcpTypes.js';
import { stripSensitiveChildEnv } from '../sandbox/osSandbox.js';

/** JSON-RPC 2.0 request envelope */
interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: unknown;
}

/** JSON-RPC 2.0 notification envelope (no id, no response expected) */
interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const DEFAULT_INIT_TIMEOUT_MS = 30_000;
const DEFAULT_LIST_TIMEOUT_MS = 30_000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const MAX_HEADER_BYTES = 16 * 1024;

const WINDOWS_SHIM_COMMANDS = new Set([
  'npx',
  'npm',
  'pnpm',
  'yarn',
  'tsx',
  'uvx',
  'bun',
  'bunx',
]);

function assertNoControlChars(value: string, label: string): void {
  if (value.includes('\0') || value.includes('\r') || value.includes('\n')) {
    throw new Error(`Invalid MCP ${label}: contains disallowed NUL/CR/LF characters`);
  }
}

function escapeCmdCommand(command: string): string {
  return command.replace(/[()%!^"<>&|;, ]/g, '^$&');
}

function escapeCmdArg(arg: string): string {
  const input = String(arg);
  let out = '';
  let backslashes = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (ch === '\\') {
      backslashes += 1;
    } else if (ch === '"') {
      out += '\\'.repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
    } else {
      if (backslashes > 0) {
        out += '\\'.repeat(backslashes);
        backslashes = 0;
      }
      out += ch;
    }
  }
  if (backslashes > 0) {
    out += '\\'.repeat(backslashes * 2);
  }
  let s = `"${out}"`;
  const meta = /[()%!^"<>&|]/g;
  s = s.replace(meta, '^$&');
  s = s.replace(meta, '^$&');
  return s;
}

function defaultFileExists(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function buildWindowsMcpSpawnSpec(
  command: string,
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
  deps?: { platform?: NodeJS.Platform; fileExists?: (p: string) => boolean },
): { command: string; args: string[]; windowsVerbatimArguments: boolean } {
  assertNoControlChars(command, 'command');
  for (const arg of args) {
    assertNoControlChars(arg, 'argument');
  }

  const platform = deps?.platform ?? process.platform;
  if (platform !== 'win32') {
    return {
      command,
      args: [...args],
      windowsVerbatimArguments: false,
    };
  }

  const fileExists = deps?.fileExists ?? defaultFileExists;
  const lowerCmd = command.toLowerCase();
  if (lowerCmd.endsWith('.ps1')) {
    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-File', command, ...args],
      windowsVerbatimArguments: false,
    };
  }

  const buildCmdExecSpec = (targetCommand: string) => {
    const escapedCmd = escapeCmdCommand(targetCommand);
    const cmdLine =
      args.length > 0
        ? `"${escapedCmd} ${args.map(escapeCmdArg).join(' ')}"`
        : `"${escapedCmd}"`;
    const rawComSpec = env?.ComSpec || env?.COMSPEC || 'cmd.exe';
    assertNoControlChars(rawComSpec, 'ComSpec');
    const comSpec = /^(?:[A-Za-z]:\\[^<>:"|?*\r\n\0]+\\)?cmd\.exe$/i.test(rawComSpec)
      ? rawComSpec
      : 'cmd.exe';
    return {
      command: comSpec,
      args: ['/d', '/s', '/c', cmdLine],
      windowsVerbatimArguments: true,
    };
  };

  if (lowerCmd.endsWith('.cmd') || lowerCmd.endsWith('.bat')) {
    return buildCmdExecSpec(command);
  }

  const hasSeparator = command.includes('/') || command.includes('\\');
  const bareName = lowerCmd.replace(/\.exe$/, '');
  if (!hasSeparator && WINDOWS_SHIM_COMMANDS.has(bareName)) {
    const pathEnv = env?.PATH || env?.Path || '';
    const dirs = pathEnv
      .split(';')
      .map((entry) => entry.trim())
      .filter(Boolean);
    for (const dir of dirs) {
      for (const ext of ['.exe', '.cmd', '.bat', '.ps1'] as const) {
        const candidate = path.win32.join(dir, `${bareName}${ext}`);
        if (!fileExists(candidate)) continue;
        if (ext === '.exe') {
          return {
            command: candidate,
            args: [...args],
            windowsVerbatimArguments: false,
          };
        }
        if (ext === '.ps1') {
          return {
            command: 'powershell.exe',
            args: ['-NoProfile', '-NonInteractive', '-File', candidate, ...args],
            windowsVerbatimArguments: false,
          };
        }
        return buildCmdExecSpec(bareName);
      }
    }
    return buildCmdExecSpec(command);
  }

  return {
    command,
    args: [...args],
    windowsVerbatimArguments: false,
  };
}

/**
 * Minimal Model Context Protocol stdio client.
 * Spawns the MCP server as a child process and communicates over stdin/stdout
 * using JSON-RPC 2.0 framed messages (`Content-Length: <n>\r\n\r\n<json>`).
 */
export class McpClient implements IMcpClient {
  public readonly serverName: string;
  public readonly transport: McpTransportType = 'stdio';

  private config: McpServerConfig;
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private nextId = 0;
  private pending = new Map<number, PendingRequest>();
  private stderrTail = '';
  private stdoutDecoder = new StringDecoder('utf8');
  private stderrDecoder = new StringDecoder('utf8');
  private discardingOversizedLine = false;
  private serverCapabilities: Record<string, unknown> | undefined;

  constructor(serverName: string, config: McpServerConfig) {
    this.serverName = serverName;
    this.config = config;
  }

  /** Whether a child process is currently alive. */
  public get isRunning(): boolean {
    return this.child !== null && this.child.exitCode === null;
  }

  /**
   * Spawn the server process and run the MCP handshake:
   * `initialize` request -> `notifications/initialized` notification.
   */
  public async start(): Promise<void> {
    if (this.child) return;
    if (!this.config.command) {
      throw new Error(`MCP stdio server '${this.serverName}' is missing 'command' in configuration`);
    }
    this.buffer = '';
    this.stderrTail = '';
    this.stdoutDecoder = new StringDecoder('utf8');
    this.stderrDecoder = new StringDecoder('utf8');
    this.discardingOversizedLine = false;
    this.serverCapabilities = undefined;

    const command = this.config.command;
    const rawArgs = this.config.args ?? [];
    assertNoControlChars(command, 'command');
    for (const arg of rawArgs) {
      assertNoControlChars(arg, 'argument');
    }

    const mergedEnv = { ...stripSensitiveChildEnv(process.env), ...this.config.env };
    let child: ChildProcessWithoutNullStreams;
    if (process.platform === 'win32') {
      const spawnSpec = buildWindowsMcpSpawnSpec(command, rawArgs, process.env);
      if (spawnSpec.windowsVerbatimArguments) {
        child = spawn(spawnSpec.command, spawnSpec.args, {
          cwd: this.config.cwd,
          env: mergedEnv,
          shell: false,
          windowsVerbatimArguments: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } else {
        child = spawn(spawnSpec.command, spawnSpec.args, {
          cwd: this.config.cwd,
          env: mergedEnv,
          shell: false,
          windowsVerbatimArguments: false,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      }
    } else {
      child = spawn(command, [...rawArgs], {
        cwd: this.config.cwd,
        env: mergedEnv,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    }
    this.child = child;

    child.stdin.on('error', (err) => {
      console.warn(`[Mcp:${this.serverName}] stdin error: ${err.message}`);
    });

    child.stdout.on('data', (chunk: Buffer) => {
      this.onStdout(this.stdoutDecoder.write(chunk));
    });
    child.stdout.on('end', () => {
      const tail = this.stdoutDecoder.end();
      if (tail) {
        this.onStdout(tail);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = this.stderrDecoder.write(chunk);
      if (text) {
        this.stderrTail = `${this.stderrTail}${text}`.slice(-8000);
        if (text.trim()) {
          console.warn(`[Mcp:${this.serverName}] stderr: ${text.trim()}`);
        }
      }
    });
    child.stderr.on('end', () => {
      const tail = this.stderrDecoder.end();
      if (tail) {
        this.stderrTail = `${this.stderrTail}${tail}`.slice(-8000);
        if (tail.trim()) {
          console.warn(`[Mcp:${this.serverName}] stderr: ${tail.trim()}`);
        }
      }
    });

    child.on('error', (err) => {
      this.rejectAllPending(
        new Error(`MCP server '${this.serverName}' failed to spawn: ${err.message}`),
      );
    });

    child.on('exit', (code, signal) => {
      this.child = null;
      this.rejectAllPending(
        new Error(
          `MCP server '${this.serverName}' exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'none'})${this.stderrTail ? ` - stderr: ${this.stderrTail}` : ''}`,
        ),
      );
    });

    try {
      const initResult = (await this.sendRequest('initialize', {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: MCP_CLIENT_CAPABILITIES,
        clientInfo: { name: MCP_CLIENT_NAME, version: MCP_CLIENT_VERSION },
      })) as { capabilities?: Record<string, unknown> } | undefined;
      if (initResult && typeof initResult === 'object' && initResult.capabilities && typeof initResult.capabilities === 'object') {
        this.serverCapabilities = initResult.capabilities;
      }
      this.sendNotification('notifications/initialized');
    } catch (err) {
      await this.stop();
      throw err;
    }
  }

  /** Return server capabilities reported during `initialize`. */
  public getServerCapabilities(): Record<string, unknown> | undefined {
    return this.serverCapabilities;
  }

  /** Fetch the list of tools exposed by this server. */
  public async listTools(): Promise<McpToolInfo[]> {
    const result = (await this.sendRequest('tools/list', {}, DEFAULT_LIST_TIMEOUT_MS)) as
      | { tools?: McpToolInfo[] }
      | undefined;
    return Array.isArray(result?.tools) ? result!.tools! : [];
  }

  /** Fetch the list of resources exposed by this server (following `nextCursor` up to 20 pages). */
  public async listResources(): Promise<McpResourceInfo[]> {
    const resources: McpResourceInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const params = cursor ? { cursor } : {};
      const result = (await this.sendRequest('resources/list', params, DEFAULT_LIST_TIMEOUT_MS)) as
        | { resources?: McpResourceInfo[]; nextCursor?: string }
        | undefined;
      if (Array.isArray(result?.resources)) {
        resources.push(...result.resources);
      }
      if (!result?.nextCursor || typeof result.nextCursor !== 'string') {
        break;
      }
      cursor = result.nextCursor;
    }
    return resources;
  }

  /** Read a single resource by URI from this server. */
  public async readResource(uri: string): Promise<McpReadResourceResult> {
    const result = (await this.sendRequest(
      'resources/read',
      { uri },
      this.config.callTimeoutMs ?? DEFAULT_LIST_TIMEOUT_MS,
    )) as McpReadResourceResult | undefined;
    if (!result || typeof result !== 'object') {
      return { contents: [] };
    }
    return result;
  }

  /** Invoke a tool on the remote server. */
  public async callTool(
    name: string,
    arguments_: Record<string, unknown>,
  ): Promise<McpToolResult> {
    const result = (await this.sendRequest(
      'tools/call',
      { name, arguments: arguments_ },
      this.config.callTimeoutMs ?? 120_000,
    )) as McpToolResult | undefined;
    if (!result || typeof result !== 'object') {
      return { content: [{ type: 'text', text: String(result ?? '') }] };
    }
    return result;
  }

  /** Send a JSON-RPC request and await its matching response. */
  private sendRequest(
    method: string,
    params: unknown,
    timeoutMs: number = DEFAULT_INIT_TIMEOUT_MS,
  ): Promise<unknown> {
    if (!this.child) {
      return Promise.reject(new Error(`MCP server '${this.serverName}' is not running`));
    }

    const id = ++this.nextId;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `MCP request timed out after ${timeoutMs}ms (method '${method}', server '${this.serverName}')`,
          ),
        );
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      const request: JsonRpcRequest = {
        jsonrpc: '2.0',
        id,
        method,
        params,
      };
      this.writeMessage(request);
    });
  }
/** Send a fire-and-forget JSON-RPC notification. */
  private sendNotification(method: string, params?: unknown): void {
    const notification: JsonRpcNotification = {
      jsonrpc: '2.0',
      method,
      params,
    };
    this.writeMessage(notification);
  }

  private writeMessage(message: JsonRpcRequest | JsonRpcNotification): void {
    if (!this.child || !this.child.stdin || !this.child.stdin.writable) {
      this.rejectAllPending(new Error(`MCP server '${this.serverName}' is not running`));
      return;
    }
    const json = JSON.stringify(message);
    // Standard MCP stdio transport is newline-delimited JSON.
    try {
      this.child.stdin.write(`${json}\n`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.rejectAllPending(
        new Error(`MCP server '${this.serverName}' stdin write failed: ${msg}`),
      );
    }
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk;
    this.parseBuffer();
  }

  /** Incremental parser supporting both standard newline-delimited JSON and Content-Length framing. */
  private parseBuffer(): void {
    while (this.buffer.length > 0) {
      if (this.discardingOversizedLine) {
        const discardNewlineIdx = this.buffer.indexOf('\n');
        if (discardNewlineIdx === -1) {
          this.buffer = '';
          return;
        }
        this.buffer = this.buffer.slice(discardNewlineIdx + 1);
        this.discardingOversizedLine = false;
        continue;
      }

      // Skip leading whitespace / blank lines
      const trimmedStart = this.buffer.search(/\S/);
      if (trimmedStart === -1) {
        this.buffer = '';
        return;
      }
      if (trimmedStart > 0) {
        this.buffer = this.buffer.slice(trimmedStart);
      }

      // Check if buffer starts with Content-Length header
      if (/^content-length:/i.test(this.buffer)) {
        // Headers may end with \r\r\n\r\r\n (Windows), \r\n\r\n, or \n\n
        const headerEndMatch = /(\r?\r?\n\r?\r?\n)/.exec(this.buffer);
        if (!headerEndMatch) {
          if (Buffer.byteLength(this.buffer, 'utf8') > MAX_HEADER_BYTES) {
            this.buffer = '';
            this.rejectAllPending(
              new Error(`MCP server '${this.serverName}' header exceeded ${MAX_HEADER_BYTES} bytes`),
            );
            void this.stop();
          }
          return;
        }

        const headerEnd = headerEndMatch.index;
        const separatorLength = headerEndMatch[0].length;
        const header = this.buffer.slice(0, headerEnd);
        const lengthMatch = /^content-length:\s*(\d+)/i.exec(header);
        if (!lengthMatch) {
          this.buffer = this.buffer.slice(headerEnd + separatorLength);
          continue;
        }

        const contentLength = parseInt(lengthMatch[1], 10);
        if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > MAX_BUFFER_BYTES) {
          this.buffer = '';
          this.rejectAllPending(
            new Error(
              `MCP server '${this.serverName}' message Content-Length (${contentLength}) exceeds ${MAX_BUFFER_BYTES} bytes`,
            ),
          );
          void this.stop();
          return;
        }
        const payloadStart = headerEnd + separatorLength;

        const byteBuf = Buffer.from(this.buffer, 'utf8');
        const headerBytes = Buffer.byteLength(this.buffer.slice(0, payloadStart), 'utf8');
        if (byteBuf.length < headerBytes + contentLength) {
          return;
        }

        const rawPayload = byteBuf.subarray(headerBytes, headerBytes + contentLength).toString('utf8');
        this.buffer = byteBuf.subarray(headerBytes + contentLength).toString('utf8');
        this.handlePayload(rawPayload);
        continue;
      }

      // Standard MCP stdio transport: newline-delimited JSON (ndjson)
      const newlineIndex = this.buffer.indexOf('\n');
      if (newlineIndex === -1) {
        if (Buffer.byteLength(this.buffer, 'utf8') > MAX_BUFFER_BYTES) {
          this.buffer = '';
          this.discardingOversizedLine = true;
          this.rejectAllPending(
            new Error(`MCP server '${this.serverName}' response exceeded ${MAX_BUFFER_BYTES} bytes`),
          );
        }
        return;
      }

      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);

      if (!line) continue;

      if (line.startsWith('{') && line.endsWith('}')) {
        this.handlePayload(line);
      } else {
        console.warn(`[Mcp:${this.serverName}] stdout non-JSON ignored: ${line.slice(0, 120)}`);
      }
    }
  }

  private handlePayload(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      console.warn(`[Mcp:${this.serverName}] Non-JSON payload dropped: ${raw.slice(0, 200)}`);
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;

    const msg = parsed as { id?: unknown; result?: unknown; error?: unknown };
    if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
      const pending = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);

      const errObj = msg.error as { message?: string } | undefined;
      if (errObj) {
        pending.reject(new Error(`MCP error (server '${this.serverName}'): ${errObj.message ?? JSON.stringify(msg.error)}`));
      } else {
        pending.resolve(msg.result);
      }
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(err);
    }
    this.pending.clear();
  }

  public async stop(): Promise<void> {
    this.serverCapabilities = undefined;
    this.rejectAllPending(new Error(`MCP server '${this.serverName}' stopped`));
    const child = this.child;
    if (!child) return;
    this.child = null;
    try { child.stdin.end(); } catch { /* stdin may already be closed */ }

    const forceKill = () => {
      if (child.exitCode !== null) return;
      if (process.platform === 'win32' && child.pid) {
        execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
      } else {
        try { child.kill('SIGKILL'); } catch { /* already dead */ }
      }
    };

    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) { resolve(); return; }
      const grace = setTimeout(() => { forceKill(); resolve(); }, 500);
      child.once('exit', () => { clearTimeout(grace); resolve(); });
    });
  }

  public getStderrTail(): string {
    return this.stderrTail;
  }
}