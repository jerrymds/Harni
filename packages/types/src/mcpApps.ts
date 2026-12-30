/**
 * Shared types and constants for MCP Apps (SEP-1865 / io.modelcontextprotocol/ui)
 * and Antigravity UI entrypoint extensions.
 */

export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';
export const MCP_APP_EXTENSION_ID = 'io.modelcontextprotocol/ui';
export const MCP_APP_AGY_UI_META_KEY = 'com.google.antigravity/ui';
export const MCP_APP_RESOURCE_URI_PREFIX = 'ui://';
export const MCP_APP_MAX_RESOURCE_BYTES = 10 * 1024 * 1024;
export const MCP_APP_MAX_RESULT_BYTES = 1 * 1024 * 1024;
export const MCP_APP_MAX_CONCURRENT_CALLS = 24;
export const MCP_APP_DEFAULT_PROTOCOL_VERSION = '2026-01-26';

export type McpToolVisibility = 'model' | 'app';
export type McpAppEntrypointType = 'aux_pane' | 'global';

export interface McpAppEntrypoint {
  type: McpAppEntrypointType;
  title?: string;
  hideFloatingComposer?: boolean;
}

export interface McpAppCspConfig {
  connectDomains?: string[];
  resourceDomains?: string[];
  frameDomains?: string[];
  baseUriDomains?: string[];
}

export interface McpAppToolUiMeta {
  resourceUri?: string;
  visibility: McpToolVisibility[];
  entrypoints: McpAppEntrypoint[];
}

export interface McpAppDescriptor {
  id: string;
  serverName: string;
  toolName: string;
  qualifiedToolName: string;
  title: string;
  description?: string;
  resourceUri: string;
  entrypoints: McpAppEntrypoint[];
  hasGlobalEntrypoint: boolean;
  hasAuxPaneEntrypoint: boolean;
  globalTitle?: string;
  auxPaneTitle?: string;
}

export interface McpAppResourcePayload {
  serverName: string;
  uri: string;
  mimeType: string;
  html: string;
  cspHeader?: string;
  csp?: McpAppCspConfig;
  prefersBorder?: boolean;
  scrollable?: boolean;
}

export interface McpAppContentItem {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  uri?: string;
  [key: string]: unknown;
}

export interface McpAppToolCallResult {
  content?: McpAppContentItem[];
  structuredContent?: unknown;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

export interface ToolResultMcpUi {
  serverName: string;
  toolName: string;
  qualifiedToolName: string;
  resourceUri: string;
  title?: string;
  entrypoints?: McpAppEntrypoint[];
  toolInput?: Record<string, unknown>;
  toolResult?: McpAppToolCallResult;
  resultTruncated?: boolean;
}
