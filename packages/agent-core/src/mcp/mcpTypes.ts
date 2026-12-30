/**
 * MCP (Model Context Protocol) client types.
 * Implements JSON-RPC 2.0 clients over stdio and Streamable HTTP
 * without depending on the official SDK.
 */

import { MCP_APP_EXTENSION_ID, MCP_APP_MIME_TYPE } from '@harni/types';

export type McpTransportType = 'stdio' | 'http';

/** OAuth configuration for remote HTTP MCP servers. */
export interface McpOAuthConfig {
  enabled?: boolean;
  clientId?: string;
  clientSecret?: string;
  scopes?: string[];
  authorizationUrl?: string;
  tokenUrl?: string;
}

/** Parsed WWW-Authenticate challenge metadata returned on HTTP 401. */
export interface McpAuthChallenge {
  resourceMetadataUrl?: string;
  scope?: string;
  realm?: string;
  error?: string;
  errorDescription?: string;
}

/** Pluggable OAuth token provider for HTTP MCP servers. */
export interface McpOAuthTokenProvider {
  getAccessToken(serverName: string): Promise<string | null>;
  refreshAccessToken(serverName: string): Promise<string | null>;
  getAuthStatus?(serverName: string): 'none' | 'authorized' | 'expired';
}

/** Common interface implemented by stdio and Streamable HTTP MCP clients. */
export interface IMcpClient {
  readonly serverName: string;
  readonly transport: McpTransportType;
  readonly isRunning: boolean;
  start(): Promise<void>;
  listTools(): Promise<McpToolInfo[]>;
  callTool(name: string, arguments_: Record<string, unknown>): Promise<McpToolResult>;
  listResources?(): Promise<McpResourceInfo[]>;
  readResource?(uri: string): Promise<McpReadResourceResult>;
  getServerCapabilities?(): Record<string, unknown> | undefined;
  stop(): Promise<void>;
  getStderrTail(): string;
  getAuthChallenge?(): McpAuthChallenge | undefined;
}

/** Single MCP server configuration entry (compatible with `mcpServers` in claude/cursor configs). */
export interface McpServerConfig {
  /** Transport type ('stdio' or 'http'). Inferred automatically if omitted. */
  type?: McpTransportType;
  /** Command to spawn (e.g. `npx`) for stdio servers */
  command?: string;
  /** Arguments passed to the command (e.g. `['-y', '@modelcontextprotocol/server-github']`) */
  args?: string[];
  /** Environment variables injected into the spawned process (merged over process.env) */
  env?: Record<string, string>;
  /** Override the default approval requirement for this server's tools. Default: true */
  requiresApproval?: boolean;
  /** Optional working directory the server process is spawned in. Default: workspace root */
  cwd?: string;
  /** Timeout in ms for a single `tools/call` request. Default: 120s */
  callTimeoutMs?: number;
  /** Whether this server is temporarily disabled */
  disabled?: boolean;
  /** Standard Streamable HTTP endpoint URL */
  url?: string;
  /** Optional SSE / HTTP remote server URL (kept for backward compatibility) */
  serverUrl?: string;
  /** Additional HTTP headers for Streamable HTTP requests */
  headers?: Record<string, string>;
  /** Optional OAuth configuration for remote HTTP MCP servers */
  oauth?: McpOAuthConfig;
  /** Explicit list of tool names that are allowed for read-only subagents/modes even without `readOnlyHint` */
  readOnlyAllowTools?: string[];
  /** Explicit list of tool names that are denied for read-only subagents */
  readOnlyDenyTools?: string[];
}

/** Full MCP configuration object as persisted in settings / localStorage. */
export interface McpServersConfig {
  mcpServers: Record<string, McpServerConfig>;
}

/** Tool info returned by a server's `tools/list` method. */
export interface McpToolInfo {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: {
    type?: string;
    properties?: Record<string, unknown>;
    required?: string[];
  };
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
  };
  _meta?: Record<string, unknown>;
}

/** Result of a `tools/call` request. */
export interface McpToolResult {
  content?: Array<{
    type: string;
    text?: string;
    data?: string;
    mimeType?: string;
    uri?: string;
    [key: string]: unknown;
  }>;
  isError?: boolean;
  structuredContent?: unknown;
  _meta?: Record<string, unknown>;
}

/** Resource metadata returned by a server's `resources/list` method. */
export interface McpResourceInfo {
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
  _meta?: Record<string, unknown>;
}

/** Single resource entry returned by a server's `resources/read` method. */
export interface McpResourceContent {
  uri: string;
  mimeType?: string;
  text?: string;
  blob?: string;
  _meta?: Record<string, unknown>;
}

/** Result of a `resources/read` request. */
export interface McpReadResourceResult {
  contents?: McpResourceContent[];
  _meta?: Record<string, unknown>;
}

/** Connection/health status of one MCP server. */
export interface McpServerStatus {
  name: string;
  transport?: McpTransportType;
  status: 'connecting' | 'connected' | 'error' | 'disconnected' | 'auth_required';
  toolCount: number;
  appCount?: number;
  error?: string;
  authStatus?: 'none' | 'authorized' | 'required' | 'expired';
  authChallenge?: McpAuthChallenge;
}

export const MCP_CLIENT_CAPABILITIES = {
  extensions: {
    [MCP_APP_EXTENSION_ID]: {
      mimeTypes: [MCP_APP_MIME_TYPE],
    },
  },
} as const;

export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_STREAMABLE_HTTP_PROTOCOL_VERSION = '2025-03-26';
export const MCP_CLIENT_NAME = 'harni';
export const MCP_CLIENT_VERSION = '0.1.0';

/** Resolve the normalized remote URL from `url` or legacy `serverUrl`. */
export function resolveMcpServerUrl(config: McpServerConfig): string | undefined {
  return (config.url || config.serverUrl)?.trim() || undefined;
}

/** Determine the transport type ('http' or 'stdio') for an MCP server configuration. */
export function resolveMcpServerTransport(config: McpServerConfig): McpTransportType {
  if (config.type === 'http') return 'http';
  if (config.type !== 'stdio' && Boolean(config.url || config.serverUrl) && !config.command) {
    return 'http';
  }
  return 'stdio';
}