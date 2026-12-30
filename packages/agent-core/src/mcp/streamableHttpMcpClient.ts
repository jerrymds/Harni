import { isUnsafeMetadataHost } from '@harni/types';
import { fetchWithSafeRedirects } from '../utils/safeFetch.js';
import { isLocalUrl, LocalOnlyModeError } from '../utils/localOnlyGuard.js';
import type {
  IMcpClient,
  McpAuthChallenge,
  McpOAuthTokenProvider,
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
  MCP_STREAMABLE_HTTP_PROTOCOL_VERSION,
  resolveMcpServerUrl,
} from './mcpTypes.js';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: unknown;
}

interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}

interface JsonRpcResponseEnvelope {
  jsonrpc?: string;
  id?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

interface SendHttpOptions {
  expectId?: number;
  timeoutMs: number;
  hasRetriedAuth?: boolean;
  isReinitializing?: boolean;
}

const DEFAULT_INIT_TIMEOUT_MS = 30_000;
const DEFAULT_LIST_TIMEOUT_MS = 30_000;
const DEFAULT_CALL_TIMEOUT_MS = 120_000;
const DELETE_TIMEOUT_MS = 3_000;
const MAX_SSE_BUFFER_BYTES = 16 * 1024 * 1024;
const MAX_SSE_EVENT_BYTES = 16 * 1024 * 1024;

/** Error thrown when an HTTP MCP server rejects a request with 401 Unauthorized. */
export class McpAuthRequiredError extends Error {
  public readonly challenge: McpAuthChallenge;
  public readonly serverName: string;

  constructor(serverName: string, challenge: McpAuthChallenge, message?: string) {
    super(message ?? `MCP server '${serverName}' requires authentication`);
    this.name = 'McpAuthRequiredError';
    this.serverName = serverName;
    this.challenge = challenge;
  }
}

function isHeaderKeyStartChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    ch === '_'
  );
}

function isHeaderKeyChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    isHeaderKeyStartChar(ch) ||
    (code >= 48 && code <= 57) ||
    ch === '-'
  );
}

/**
 * Parse a `WWW-Authenticate` header (e.g. `Bearer resource_metadata="...", scope="..."`)
 * into structured challenge metadata using a single-pass O(n) scanner.
 * Supports quoted and unquoted parameter values.
 */
export function parseWwwAuthenticateHeader(header: string | null): McpAuthChallenge {
  if (!header) return {};
  const challenge: McpAuthChallenge = {};
  const len = header.length;
  let i = 0;

  while (i < len) {
    // Skip delimiters and whitespace
    while (i < len && (header[i] === ' ' || header[i] === '\t' || header[i] === ',')) {
      i += 1;
    }
    if (i >= len) break;

    if (!isHeaderKeyStartChar(header[i]!)) {
      i += 1;
      continue;
    }

    const keyStart = i;
    while (i < len && isHeaderKeyChar(header[i]!)) {
      i += 1;
    }
    const key = header.slice(keyStart, i).toLowerCase();

    if (i >= len || header[i] !== '=') {
      // Token without '=' (e.g. auth scheme name like "Bearer") — skip until whitespace/comma
      while (i < len && header[i] !== ' ' && header[i] !== '\t' && header[i] !== ',') {
        i += 1;
      }
      continue;
    }

    i += 1; // skip '='
    let rawValue = '';

    if (i < len && header[i] === '"') {
      i += 1; // skip opening quote
      let closed = false;
      while (i < len) {
        const ch = header[i]!;
        if (ch === '\\' && i + 1 < len) {
          const next = header[i + 1]!;
          rawValue += next === '"' || next === '\\' ? next : `\\${next}`;
          i += 2;
          continue;
        }
        if (ch === '"') {
          i += 1;
          closed = true;
          break;
        }
        rawValue += ch;
        i += 1;
      }
      if (!closed) {
        break;
      }
    } else {
      const valStart = i;
      while (i < len && header[i] !== ',' && header[i] !== ' ' && header[i] !== '\t') {
        i += 1;
      }
      if (i === valStart) {
        continue;
      }
      rawValue = header.slice(valStart, i);
    }

    switch (key) {
      case 'resource_metadata':
        challenge.resourceMetadataUrl = rawValue;
        break;
      case 'scope':
        challenge.scope = rawValue;
        break;
      case 'realm':
        challenge.realm = rawValue;
        break;
      case 'error':
        challenge.error = rawValue;
        break;
      case 'error_description':
        challenge.errorDescription = rawValue;
        break;
      default:
        break;
    }
  }
  return challenge;
}

/**
 * Validate a remote MCP Streamable HTTP endpoint URL.
 * Requires a valid URL with `http:` or `https:` protocol and blocks metadata/link-local hosts.
 */
export function validateRemoteMcpUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('MCP HTTP server URL is required');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid MCP HTTP server URL '${rawUrl}': ${msg}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Unsupported MCP server URL protocol '${parsed.protocol}': only http: and https: are allowed`,
    );
  }
  if (isUnsafeMetadataHost(parsed.hostname)) {
    throw new Error(
      `Unsafe MCP server URL '${rawUrl}': blocked metadata/link-local host '${parsed.hostname}'`,
    );
  }
  return parsed;
}

/**
 * Model Context Protocol Streamable HTTP client (MCP spec 2025-03-26).
 * Uses Node native `fetch`, `AbortController`, and `TextDecoder` with zero external dependencies.
 */
export class StreamableHttpMcpClient implements IMcpClient {
  public readonly serverName: string;
  public readonly transport: McpTransportType = 'http';

  private config: McpServerConfig;
  private tokenProvider?: McpOAuthTokenProvider;
  private isLocalOnlyMode?: () => boolean;
  private endpointUrl: URL | null = null;
  private sessionId: string | undefined;
  private negotiatedProtocolVersion: string = MCP_STREAMABLE_HTTP_PROTOCOL_VERSION;
  private connected = false;
  private nextId = 0;
  private stderrTail = '';
  private lastAuthChallenge: McpAuthChallenge | undefined;
  private serverCapabilities: Record<string, unknown> | undefined;
  private inFlightControllers = new Set<AbortController>();

  constructor(
    serverName: string,
    config: McpServerConfig,
    tokenProvider?: McpOAuthTokenProvider,
    isLocalOnlyMode?: () => boolean,
  ) {
    this.serverName = serverName;
    this.config = config;
    this.tokenProvider = tokenProvider;
    this.isLocalOnlyMode = isLocalOnlyMode;
  }

  private assertUrlAllowed(targetUrl: string): URL {
    const parsed = validateRemoteMcpUrl(targetUrl);
    if (this.isLocalOnlyMode?.() && !isLocalUrl(targetUrl)) {
      throw new LocalOnlyModeError({
        provider: `mcp:${this.serverName}`,
        baseURL: targetUrl,
        purpose: 'MCP HTTP connection',
      });
    }
    return parsed;
  }

  /** Whether the client has completed initialization and has not been stopped. */
  public get isRunning(): boolean {
    return this.connected;
  }

  /** Returns the last recorded diagnostic/error message, or empty string if none. */
  public getStderrTail(): string {
    return this.stderrTail;
  }

  /** Returns the last HTTP 401 WWW-Authenticate challenge, if any. */
  public getAuthChallenge(): McpAuthChallenge | undefined {
    return this.lastAuthChallenge;
  }

  private recordError(message: string): void {
    this.stderrTail = message.slice(-8000);
  }

  /**
   * Validate endpoint URL and run the MCP Streamable HTTP handshake:
   * `initialize` -> `notifications/initialized`.
   */
  public async start(): Promise<void> {
    if (this.connected) return;
    this.stderrTail = '';
    this.lastAuthChallenge = undefined;
    this.serverCapabilities = undefined;
    this.sessionId = undefined;
    this.negotiatedProtocolVersion = MCP_STREAMABLE_HTTP_PROTOCOL_VERSION;

    const urlStr = resolveMcpServerUrl(this.config) ?? '';
    this.endpointUrl = this.assertUrlAllowed(urlStr);

    try {
      await this.performHandshake();
      this.connected = true;
    } catch (err) {
      this.connected = false;
      throw err;
    }
  }

  /** Return server capabilities reported during `initialize`. */
  public getServerCapabilities(): Record<string, unknown> | undefined {
    return this.serverCapabilities;
  }

  /** Fetch the list of tools exposed by this server. */
  public async listTools(): Promise<McpToolInfo[]> {
    if (!this.connected) {
      throw new Error(`MCP server '${this.serverName}' is not running`);
    }
    const result = (await this.sendRequest('tools/list', {}, DEFAULT_LIST_TIMEOUT_MS)) as
      | { tools?: McpToolInfo[] }
      | undefined;
    return Array.isArray(result?.tools) ? result.tools : [];
  }

  /** Fetch the list of resources exposed by this server (following `nextCursor` up to 20 pages). */
  public async listResources(): Promise<McpResourceInfo[]> {
    if (!this.connected) {
      throw new Error(`MCP server '${this.serverName}' is not running`);
    }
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
    if (!this.connected) {
      throw new Error(`MCP server '${this.serverName}' is not running`);
    }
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
    if (!this.connected) {
      throw new Error(`MCP server '${this.serverName}' is not running`);
    }
    const result = (await this.sendRequest(
      'tools/call',
      { name, arguments: arguments_ },
      this.config.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS,
    )) as McpToolResult | undefined;
    if (!result || typeof result !== 'object') {
      return { content: [{ type: 'text', text: String(result ?? '') }] };
    }
    return result;
  }

  /** Abort in-flight requests and send best-effort DELETE to terminate any active session. */
  public async stop(): Promise<void> {
    this.connected = false;
    this.serverCapabilities = undefined;
    for (const controller of this.inFlightControllers) {
      controller.abort(new Error(`MCP server '${this.serverName}' stopped`));
    }
    this.inFlightControllers.clear();

    const activeSessionId = this.sessionId;
    const activeEndpoint = this.endpointUrl;
    this.sessionId = undefined;
    this.endpointUrl = null;

    if (activeSessionId && activeEndpoint) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), DELETE_TIMEOUT_MS);
      try {
        const headers = await this.buildHeaders(undefined, activeSessionId);
        await fetchWithSafeRedirects(
          activeEndpoint.toString(),
          {
            method: 'DELETE',
            headers,
            signal: controller.signal,
          },
          {
            validateUrl: (targetUrl) => {
              this.assertUrlAllowed(targetUrl);
            },
          },
        );
      } catch {
        // Best-effort session cleanup; ignore network/abort errors.
      } finally {
        clearTimeout(timer);
      }
    }
  }

  private async performHandshake(): Promise<void> {
    const id = ++this.nextId;
    const initRequest: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method: 'initialize',
      params: {
        protocolVersion: MCP_STREAMABLE_HTTP_PROTOCOL_VERSION,
        capabilities: MCP_CLIENT_CAPABILITIES,
        clientInfo: { name: MCP_CLIENT_NAME, version: MCP_CLIENT_VERSION },
      },
    };
    const initResult = await this.sendHttpMessage(initRequest, {
      expectId: id,
      timeoutMs: DEFAULT_INIT_TIMEOUT_MS,
      isReinitializing: true,
    });

    if (initResult && typeof initResult === 'object') {
      const initObj = initResult as {
        protocolVersion?: unknown;
        capabilities?: unknown;
      };
      if (typeof initObj.protocolVersion === 'string') {
        this.negotiatedProtocolVersion = initObj.protocolVersion;
      }
      if (initObj.capabilities && typeof initObj.capabilities === 'object' && !Array.isArray(initObj.capabilities)) {
        this.serverCapabilities = initObj.capabilities as Record<string, unknown>;
      }
    }

    const notification: JsonRpcNotification = {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    };
    await this.sendHttpMessage(notification, {
      timeoutMs: DEFAULT_INIT_TIMEOUT_MS,
      isReinitializing: true,
    });
  }

  private async sendRequest(
    method: string,
    params: unknown,
    timeoutMs: number,
  ): Promise<unknown> {
    const id = ++this.nextId;
    const request: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      params,
    };
    return await this.sendHttpMessage(request, {
      expectId: id,
      timeoutMs,
    });
  }

  private hasConfiguredAuthorizationHeader(): boolean {
    if (!this.config.headers) return false;
    return Object.keys(this.config.headers).some(
      (key) => key.toLowerCase() === 'authorization',
    );
  }

  private async buildHeaders(
    overrideBearerToken?: string,
    explicitSessionId?: string,
  ): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': this.negotiatedProtocolVersion,
    };

    const sid = explicitSessionId ?? this.sessionId;
    if (sid) {
      headers['Mcp-Session-Id'] = sid;
    }

    if (this.config.headers) {
      for (const [key, value] of Object.entries(this.config.headers)) {
        if (value !== undefined) {
          headers[key] = value;
        }
      }
    }

    if (!this.hasConfiguredAuthorizationHeader()) {
      if (overrideBearerToken) {
        headers['Authorization'] = `Bearer ${overrideBearerToken}`;
      } else if (this.tokenProvider) {
        const token = await this.tokenProvider.getAccessToken(this.serverName);
        if (token) {
          headers['Authorization'] = `Bearer ${token}`;
        }
      }
    }

    return headers;
  }

  private async sendHttpMessage(
    payload: JsonRpcRequest | JsonRpcNotification,
    options: SendHttpOptions,
    overrideBearerToken?: string,
  ): Promise<unknown> {
    const endpoint = this.endpointUrl;
    if (!endpoint) {
      throw new Error(`MCP server '${this.serverName}' is not running`);
    }
    this.assertUrlAllowed(endpoint.toString());

    const headers = await this.buildHeaders(overrideBearerToken);
    const hadSessionId = Boolean(headers['Mcp-Session-Id']);

    const controller = new AbortController();
    this.inFlightControllers.add(controller);
    const timer = setTimeout(() => {
      controller.abort(
        new Error(
          `MCP HTTP request timed out after ${options.timeoutMs}ms (server '${this.serverName}')`,
        ),
      );
    }, options.timeoutMs);

    try {
      const res = await fetchWithSafeRedirects(
        endpoint.toString(),
        {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: controller.signal,
        },
        {
          validateUrl: (targetUrl) => {
            this.assertUrlAllowed(targetUrl);
          },
        },
      );

      const returnedSessionId = res.headers.get('mcp-session-id');
      if (returnedSessionId) {
        this.sessionId = returnedSessionId;
      }

      if (res.status === 401) {
        await res.body?.cancel().catch(() => {});
        const challenge = parseWwwAuthenticateHeader(res.headers.get('www-authenticate'));
        this.lastAuthChallenge = challenge;

        if (this.tokenProvider && !options.hasRetriedAuth && !this.hasConfiguredAuthorizationHeader()) {
          const refreshed = await this.tokenProvider.refreshAccessToken(this.serverName);
          if (refreshed) {
            return await this.sendHttpMessage(
              payload,
              { ...options, hasRetriedAuth: true },
              refreshed,
            );
          }
        }

        const err = new McpAuthRequiredError(
          this.serverName,
          challenge,
          `MCP server '${this.serverName}' returned 401 Unauthorized`,
        );
        this.recordError(err.message);
        throw err;
      }

      if (res.status === 404 && hadSessionId && !options.isReinitializing) {
        await res.body?.cancel().catch(() => {});
        this.sessionId = undefined;
        await this.performHandshake();
        return await this.sendHttpMessage(payload, {
          ...options,
          isReinitializing: true,
        });
      }

      if (options.expectId === undefined && (res.status === 202 || res.status === 200 || res.status === 204)) {
        await res.body?.cancel().catch(() => {});
        return undefined;
      }

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        const msg = `MCP HTTP error ${res.status} ${res.statusText} (server '${this.serverName}')${bodyText ? `: ${bodyText.slice(0, 500)}` : ''}`;
        this.recordError(msg);
        throw new Error(msg);
      }

      if (options.expectId === undefined) {
        await res.body?.cancel().catch(() => {});
        return undefined;
      }

      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      if (contentType.includes('text/event-stream')) {
        return await this.readSseResponse(res, options.expectId);
      }

      if (contentType.includes('application/json')) {
        const text = await res.text();
        const parsed: unknown = JSON.parse(text);
        const match = this.extractMatchingResponse(parsed, options.expectId);
        if (!match) {
          throw new Error(
            `MCP JSON response did not contain a result for request id ${options.expectId} (server '${this.serverName}')`,
          );
        }
        return this.unwrapJsonRpcResponse(match);
      }

      const fallbackText = await res.text().catch(() => '');
      const msg = `Unexpected Content-Type '${contentType || 'none'}' from MCP server '${this.serverName}'${fallbackText ? `: ${fallbackText.slice(0, 200)}` : ''}`;
      this.recordError(msg);
      throw new Error(msg);
    } catch (err) {
      if (!(err instanceof McpAuthRequiredError)) {
        const msg = err instanceof Error ? err.message : String(err);
        this.recordError(msg);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      this.inFlightControllers.delete(controller);
    }
  }

  private async readSseResponse(res: Response, expectedId: number): Promise<unknown> {
    if (!res.body) {
      throw new Error(`Empty SSE stream body from MCP server '${this.serverName}'`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let dataLines: string[] = [];
    let eventDataBytes = 0;

    const dispatchEvent = (): { matched: true; value: unknown } | { matched: false } => {
      if (dataLines.length === 0) return { matched: false };
      const rawData = dataLines.join('\n');
      dataLines = [];
      eventDataBytes = 0;
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawData);
      } catch {
        return { matched: false };
      }
      const match = this.extractMatchingResponse(parsed, expectedId);
      if (!match) return { matched: false };
      return { matched: true, value: this.unwrapJsonRpcResponse(match) };
    };

    const processLine = (rawLine: string): { matched: true; value: unknown } | { matched: false } => {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (line === '') {
        return dispatchEvent();
      }
      if (line.startsWith(':')) {
        return { matched: false };
      }
      if (line.startsWith('data:')) {
        const value = line.slice(5);
        const normalizedValue = value.startsWith(' ') ? value.slice(1) : value;
        eventDataBytes += Buffer.byteLength(normalizedValue, 'utf8') + 1;
        if (eventDataBytes > MAX_SSE_EVENT_BYTES) {
          throw new Error(
            `MCP SSE event payload exceeded ${MAX_SSE_EVENT_BYTES} bytes (server '${this.serverName}')`,
          );
        }
        dataLines.push(normalizedValue);
      }
      // `event:`, `id:`, `retry:` fields are acknowledged; JSON-RPC id matching drives resolution.
      return { matched: false };
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          if (buffer.length > 0) {
            const finalResult = processLine(buffer);
            if (finalResult.matched) {
              return finalResult.value;
            }
          }
          const trailing = dispatchEvent();
          if (trailing.matched) {
            return trailing.value;
          }
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        if (Buffer.byteLength(buffer, 'utf8') > MAX_SSE_BUFFER_BYTES) {
          throw new Error(
            `MCP SSE stream buffer exceeded ${MAX_SSE_BUFFER_BYTES} bytes (server '${this.serverName}')`,
          );
        }
        let newlineIdx = buffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx);
          buffer = buffer.slice(newlineIdx + 1);
          const result = processLine(line);
          if (result.matched) {
            await reader.cancel().catch(() => {});
            return result.value;
          }
          newlineIdx = buffer.indexOf('\n');
        }
      }
    } catch (err) {
      await reader.cancel().catch(() => {});
      throw err;
    } finally {
      reader.releaseLock();
    }

    throw new Error(
      `MCP SSE stream ended without a response for request id ${expectedId} (server '${this.serverName}')`,
    );
  }

  private extractMatchingResponse(
    payload: unknown,
    expectedId: number,
  ): JsonRpcResponseEnvelope | undefined {
    const isMatch = (item: unknown): item is JsonRpcResponseEnvelope => {
      if (!item || typeof item !== 'object') return false;
      const obj = item as JsonRpcResponseEnvelope;
      return obj.id === expectedId && ('result' in obj || 'error' in obj);
    };

    if (Array.isArray(payload)) {
      return payload.find(isMatch);
    }
    return isMatch(payload) ? payload : undefined;
  }

  private unwrapJsonRpcResponse(msg: JsonRpcResponseEnvelope): unknown {
    if (msg.error !== undefined) {
      const errMsg = msg.error.message ?? JSON.stringify(msg.error);
      throw new Error(`MCP error (server '${this.serverName}'): ${errMsg}`);
    }
    return msg.result;
  }
}
