import {
  MCP_APP_MAX_CONCURRENT_CALLS,
  MCP_APP_MAX_RESOURCE_BYTES,
  MCP_APP_MAX_RESULT_BYTES,
  MCP_APP_RESOURCE_URI_PREFIX,
  type JSONSchemaProperty,
  type McpAppDescriptor,
  type McpAppResourcePayload,
  type McpAppToolCallResult,
  type McpAppToolUiMeta,
  type ToolDefinition,
  type ToolResult,
  type ToolResultMcpUi,
} from '@harni/types';
import {
  buildMcpAppCspHeader,
  injectCspIntoMcpAppHtml,
  isMcpAppMimeType,
  isToolVisibleToApp,
  isToolVisibleToModel,
  McpAppError,
  parseMcpResourceUiMeta,
  parseMcpToolUiMeta,
} from './mcpAppMetadata.js';
import { McpClient } from './mcpClient.js';
import {
  McpAuthRequiredError,
  StreamableHttpMcpClient,
} from './streamableHttpMcpClient.js';
import {
  resolveMcpServerTransport,
  resolveMcpServerUrl,
  type IMcpClient,
  type McpAuthChallenge,
  type McpOAuthTokenProvider,
  type McpServerConfig,
  type McpServerStatus,
  type McpToolInfo,
  type McpToolResult,
} from './mcpTypes.js';
import { isLocalUrl, LocalOnlyModeError } from '../utils/localOnlyGuard.js';

/** Namespace prefix for MCP-sourced tools exposed to the LLM. */
const MCP_TOOL_PREFIX = 'mcp__';

/** Internal registry entry combining definition + routing metadata. */
interface McpToolEntry {
  definition: ToolDefinition;
  serverName: string;
  toolName: string;
  title?: string;
  description?: string;
  requiresApproval: boolean;
  allowedForReadOnly: boolean;
  uiMeta: McpAppToolUiMeta;
  visibleToModel: boolean;
  visibleToApp: boolean;
}

export interface McpManagerConnectResult {
  connected: string[];
  failed: Array<{ name: string; error: string }>;
}

export interface McpManagerOptions {
  workspaceRoot?: string;
  oauthTokenProvider?: McpOAuthTokenProvider;
  localOnlyMode?: boolean;
  onAppsChanged?: (apps: McpAppDescriptor[]) => void;
}

/**
 * Owns the lifecycle of all configured MCP servers and exposes their tools
 * to the Agent engine under prefixed names (`mcp__<server>__<tool>`).
 */
export class McpServerManager {
  private workspaceRoot?: string;
  private oauthTokenProvider?: McpOAuthTokenProvider;
  private localOnlyMode = false;
  private onAppsChanged?: (apps: McpAppDescriptor[]) => void;
  private configs = new Map<string, McpServerConfig>();
  private clients = new Map<string, IMcpClient>();
  private tools = new Map<string, McpToolEntry>();
  private toolsByServerAndName = new Map<string, McpToolEntry>();
  private inFlightAppCalls = new Map<string, number>();
  private serverErrors = new Map<string, string>();
  private authChallenges = new Map<string, McpAuthChallenge>();
  private disconnectedServers = new Set<string>();

  constructor(options: McpManagerOptions = {}) {
    this.workspaceRoot = options.workspaceRoot;
    this.oauthTokenProvider = options.oauthTokenProvider;
    this.localOnlyMode = Boolean(options.localOnlyMode);
    this.onAppsChanged = options.onAppsChanged;
  }

  private serverToolKey(serverName: string, toolName: string): string {
    return `${serverName}\0${toolName}`;
  }

  private notifyAppsChanged(): void {
    if (!this.onAppsChanged) return;
    try {
      this.onAppsChanged(this.listAppEntrypoints());
    } catch (err) {
      console.warn('[McpServerManager] onAppsChanged listener error:', err);
    }
  }

  public isLocalOnlyMode(): boolean {
    return this.localOnlyMode;
  }

  public setLocalOnlyMode(enabled: boolean): void {
    this.localOnlyMode = Boolean(enabled);
    if (!this.localOnlyMode) return;

    let disconnectedAny = false;
    for (const [name, config] of this.configs) {
      if (resolveMcpServerTransport(config) !== 'http') continue;
      const rawUrl = resolveMcpServerUrl(config) ?? '';
      if (isLocalUrl(rawUrl)) continue;

      this.removeToolsForServer(name);
      const client = this.clients.get(name);
      if (client) {
        this.clients.delete(name);
        void client.stop().catch(() => {});
        disconnectedAny = true;
      }
      this.authChallenges.delete(name);
      this.serverErrors.set(
        name,
        new LocalOnlyModeError({
          provider: `mcp:${name}`,
          baseURL: rawUrl,
          purpose: 'MCP HTTP connection',
        }).message,
      );
    }
    if (disconnectedAny) {
      this.notifyAppsChanged();
    }
  }

  public setOAuthTokenProvider(provider: McpOAuthTokenProvider | undefined): void {
    this.oauthTokenProvider = provider;
  }

  private createClient(serverName: string, config: McpServerConfig): IMcpClient {
    const transport = resolveMcpServerTransport(config);
    if (transport === 'http') {
      const rawUrl = resolveMcpServerUrl(config) ?? '';
      if (this.localOnlyMode && !isLocalUrl(rawUrl)) {
        throw new LocalOnlyModeError({
          provider: `mcp:${serverName}`,
          baseURL: rawUrl,
          purpose: 'MCP HTTP connection',
        });
      }
      return new StreamableHttpMcpClient(
        serverName,
        config,
        this.oauthTokenProvider,
        () => this.localOnlyMode,
      );
    }
    return new McpClient(serverName, {
      ...config,
      cwd: config.cwd ?? this.workspaceRoot,
    });
  }

  public getWorkspaceRoot(): string | undefined {
    return this.workspaceRoot;
  }

  public setWorkspaceRoot(root: string): void {
    this.workspaceRoot = root;
  }

  /** Sanitize a server/tool name so it can safely be embedded in a tool name. */
  private sanitizeSegment(segment: string): string {
    return segment.replace(/[^A-Za-z0-9_-]/g, '_');
  }

  /** Build the qualified tool name: `mcp__<server>__<tool>`. */
  private buildQualifiedName(serverName: string, toolName: string): string {
    return `${MCP_TOOL_PREFIX}${this.sanitizeSegment(serverName)}__${this.sanitizeSegment(toolName)}`;
  }

  /**
   * (Re)connect all servers defined in the config, refreshing the tool registry.
   * Servers that fail to start are reported but do not abort the others.
   */
  public async connectAll(
    servers: Record<string, McpServerConfig>,
    workspaceRoot?: string,
  ): Promise<McpManagerConnectResult> {
    if (workspaceRoot) this.workspaceRoot = workspaceRoot;

    // Disconnect servers that were removed from the config.
    for (const [name, client] of this.clients) {
      if (!servers[name]) {
        await client.stop();
        this.clients.delete(name);
      }
    }

    this.configs.clear();
    this.tools.clear();
    this.toolsByServerAndName.clear();
    this.serverErrors.clear();
    this.authChallenges.clear();
    this.disconnectedServers.clear();

    const connected: string[] = [];
    const failed: Array<{ name: string; error: string }> = [];

    for (const [serverName, config] of Object.entries(servers)) {
      this.configs.set(serverName, config);

      if (config.disabled) {
        const existing = this.clients.get(serverName);
        if (existing) {
          await existing.stop();
          this.clients.delete(serverName);
        }
        continue;
      }

      const prevClient = this.clients.get(serverName);
      if (prevClient) {
        await prevClient.stop();
        this.clients.delete(serverName);
      }

      try {
        const client = this.createClient(serverName, config);
        await client.start();
        const mcpTools = await client.listTools();

        this.clients.set(serverName, client);

        for (const tool of mcpTools) {
          this.registerTool(client, tool, config);
        }
        connected.push(serverName);
      } catch (err) {
        if (err instanceof McpAuthRequiredError) {
          this.authChallenges.set(serverName, err.challenge);
        }
        const errMsg = err instanceof Error ? err.message : String(err);
        this.serverErrors.set(serverName, errMsg);
        failed.push({
          name: serverName,
          error: errMsg,
        });
      }
    }

    this.notifyAppsChanged();
    return { connected, failed };
  }

  /**
   * Reconnect a single configured MCP server without restarting other servers.
   * Useful after completing an OAuth authorization flow for a remote server.
   */
  public async reconnectServer(
    serverName: string,
  ): Promise<{ connected: boolean; error?: string; authRequired?: boolean }> {
    const config = this.configs.get(serverName);
    if (!config) {
      return { connected: false, error: `Unknown MCP server '${serverName}'` };
    }

    this.removeToolsForServer(serverName);

    const existing = this.clients.get(serverName);
    if (existing) {
      await existing.stop();
      this.clients.delete(serverName);
    }

    this.serverErrors.delete(serverName);
    this.authChallenges.delete(serverName);
    this.disconnectedServers.delete(serverName);

    if (config.disabled) {
      return { connected: false, error: `MCP server '${serverName}' is disabled` };
    }

    try {
      const client = this.createClient(serverName, config);
      await client.start();
      const mcpTools = await client.listTools();

      this.clients.set(serverName, client);
      for (const tool of mcpTools) {
        this.registerTool(client, tool, config);
      }
      this.notifyAppsChanged();
      return { connected: true };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.serverErrors.set(serverName, errMsg);
      this.notifyAppsChanged();
      if (err instanceof McpAuthRequiredError) {
        this.authChallenges.set(serverName, err.challenge);
        return { connected: false, error: errMsg, authRequired: true };
      }
      return { connected: false, error: errMsg, authRequired: false };
    }
  }

  /**
   * Disconnect a single MCP server and clear its registered tools (e.g. on OAuth revocation).
   */
  public async disconnectServer(serverName: string): Promise<void> {
    this.removeToolsForServer(serverName);
    const existing = this.clients.get(serverName);
    if (existing) {
      await existing.stop();
      this.clients.delete(serverName);
    }
    this.serverErrors.delete(serverName);
    this.authChallenges.delete(serverName);
    this.disconnectedServers.add(serverName);
    this.notifyAppsChanged();
  }

  private removeToolsForServer(serverName: string): void {
    for (const [key, entry] of this.tools) {
      if (entry.serverName === serverName) {
        this.tools.delete(key);
      }
    }
    for (const [key, entry] of this.toolsByServerAndName) {
      if (entry.serverName === serverName) {
        this.toolsByServerAndName.delete(key);
      }
    }
  }

  private registerTool(
    client: IMcpClient,
    tool: McpToolInfo,
    config: McpServerConfig,
  ): void {
    if (!tool.name) {
      console.warn(
        `[Mcp:${client.serverName}] Skipping tool without name`,
      );
      return;
    }

    const uiMeta = parseMcpToolUiMeta(tool);
    const visibleToModel = isToolVisibleToModel(uiMeta);
    const visibleToApp = isToolVisibleToApp(uiMeta);

    if (!tool.description && visibleToModel) {
      console.warn(
        `[Mcp:${client.serverName}] Tool '${tool.name}' has no description; using fallback`,
      );
    }

    const effectiveDescription = tool.description || tool.title || tool.name;
    const qualifiedName = this.buildQualifiedName(client.serverName, tool.name);
    const requiresApproval =
      config.requiresApproval !== undefined ? config.requiresApproval : true;
    const isExplicitlyDenied =
      tool.annotations?.destructiveHint === true ||
      tool.annotations?.readOnlyHint === false ||
      (config.readOnlyDenyTools?.includes(tool.name) ?? false);
    const isExplicitlyAllowed =
      tool.annotations?.readOnlyHint === true ||
      (config.readOnlyAllowTools?.includes(tool.name) ?? false);
    const allowedForReadOnly = !isExplicitlyDenied && isExplicitlyAllowed;

    const definition: ToolDefinition = {
      name: qualifiedName,
      description: `[MCP:${client.serverName}] ${effectiveDescription}`,
      parameters: {
        type: 'object',
        properties:
          (tool.inputSchema?.properties as Record<string, JSONSchemaProperty>) || {},
        required: tool.inputSchema?.required,
      },
      requiresApproval,
    };

    const entry: McpToolEntry = {
      definition,
      serverName: client.serverName,
      toolName: tool.name,
      title: tool.title,
      description: tool.description,
      requiresApproval,
      allowedForReadOnly,
      uiMeta,
      visibleToModel,
      visibleToApp,
    };

    this.tools.set(qualifiedName, entry);
    this.toolsByServerAndName.set(this.serverToolKey(client.serverName, tool.name), entry);
  }

  /** All model-visible MCP tool definitions available to the Agent. */
  public getToolDefinitions(): ToolDefinition[] {
    return Array.from(this.tools.values())
      .filter((entry) => entry.visibleToModel !== false)
      .map((entry) => entry.definition);
  }

  /** Look up one model-visible MCP tool definition by its qualified name. */
  public getTool(name: string): ToolDefinition | undefined {
    const entry = this.tools.get(name);
    return entry && entry.visibleToModel !== false ? entry.definition : undefined;
  }

  /** Approval requirement for a qualified model-visible tool (inherits from server config). */
  public getToolRequiresApproval(name: string): boolean {
    const entry = this.tools.get(name);
    return entry && entry.visibleToModel !== false ? entry.requiresApproval : false;
  }

  /** Whether a model-visible MCP tool is allowed for read-only subagents. */
  public isToolAllowedForReadOnly(name: string): boolean {
    const entry = this.tools.get(name);
    return entry && entry.visibleToModel !== false ? entry.allowedForReadOnly : false;
  }

  /** List all discovered MCP App entrypoints on currently running servers. */
  public listAppEntrypoints(): McpAppDescriptor[] {
    const apps: McpAppDescriptor[] = [];
    for (const entry of this.tools.values()) {
      const resourceUri = entry.uiMeta.resourceUri;
      if (!resourceUri) continue;
      const client = this.clients.get(entry.serverName);
      if (!client || !client.isRunning) continue;

      const globalEp = entry.uiMeta.entrypoints.find((ep) => ep.type === 'global');
      const auxPaneEp = entry.uiMeta.entrypoints.find((ep) => ep.type === 'aux_pane');
      const title = entry.title || globalEp?.title || auxPaneEp?.title || entry.toolName;

      apps.push({
        id: `${entry.serverName}:${entry.toolName}`,
        serverName: entry.serverName,
        toolName: entry.toolName,
        qualifiedToolName: entry.definition.name,
        title,
        ...(entry.description ? { description: entry.description } : {}),
        resourceUri,
        entrypoints: entry.uiMeta.entrypoints,
        hasGlobalEntrypoint: Boolean(globalEp),
        hasAuxPaneEntrypoint: Boolean(auxPaneEp),
        ...(globalEp?.title ? { globalTitle: globalEp.title } : {}),
        ...(auxPaneEp?.title ? { auxPaneTitle: auxPaneEp.title } : {}),
      });
    }
    return apps;
  }

  /** Read and sanitize an MCP App HTML resource (`ui://...`) from a connected server. */
  public async readAppResource(
    serverName: string,
    uri: string,
  ): Promise<McpAppResourcePayload> {
    if (!uri || !uri.startsWith(MCP_APP_RESOURCE_URI_PREFIX)) {
      throw new McpAppError(
        400,
        'INVALID_RESOURCE_URI',
        `MCP App resource URI must start with '${MCP_APP_RESOURCE_URI_PREFIX}'`,
      );
    }

    const client = this.clients.get(serverName);
    if (!client || !client.isRunning) {
      throw new McpAppError(
        503,
        'SERVER_NOT_RUNNING',
        `MCP server '${serverName}' is not running`,
      );
    }

    if (typeof client.readResource !== 'function') {
      throw new McpAppError(
        501,
        'RESOURCES_UNSUPPORTED',
        `MCP server '${serverName}' client does not support resources/read`,
      );
    }

    const readResult = await client.readResource(uri);
    const contents = Array.isArray(readResult?.contents) ? readResult.contents : [];
    const content = contents.find((item) => item.uri === uri) ?? contents[0];

    if (!content) {
      throw new McpAppError(
        404,
        'RESOURCE_NOT_FOUND',
        `MCP App resource '${uri}' returned no contents on server '${serverName}'`,
      );
    }

    if (!isMcpAppMimeType(content.mimeType)) {
      throw new McpAppError(
        422,
        'INVALID_MIME_TYPE',
        `MCP App resource '${uri}' has unsupported MIME type '${content.mimeType ?? 'none'}'`,
      );
    }

    let rawHtml = '';
    if (typeof content.text === 'string') {
      rawHtml = content.text;
    } else if (typeof content.blob === 'string') {
      rawHtml = Buffer.from(content.blob, 'base64').toString('utf8');
    }

    if (!rawHtml.trim()) {
      throw new McpAppError(
        422,
        'EMPTY_RESOURCE',
        `MCP App resource '${uri}' is empty`,
      );
    }

    const byteLength = Buffer.byteLength(rawHtml, 'utf8');
    if (byteLength > MCP_APP_MAX_RESOURCE_BYTES) {
      throw new McpAppError(
        413,
        'RESOURCE_TOO_LARGE',
        `MCP App resource '${uri}' (${byteLength} bytes) exceeds ${MCP_APP_MAX_RESOURCE_BYTES} bytes limit`,
      );
    }

    const uiMeta = parseMcpResourceUiMeta(content);
    const cspHeader = buildMcpAppCspHeader(uiMeta.csp);
    const html = injectCspIntoMcpAppHtml(rawHtml, cspHeader);

    return {
      serverName,
      uri: content.uri || uri,
      mimeType: content.mimeType!,
      html,
      cspHeader,
      ...(uiMeta.csp ? { csp: uiMeta.csp } : {}),
      ...(uiMeta.prefersBorder !== undefined ? { prefersBorder: uiMeta.prefersBorder } : {}),
      scrollable: uiMeta.scrollable,
    };
  }

  /** Execute an app-visible tool strictly scoped to the owning MCP server. */
  public async callAppTool(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<McpAppToolCallResult> {
    const client = this.clients.get(serverName);
    if (!client || !client.isRunning) {
      throw new McpAppError(
        503,
        'SERVER_NOT_RUNNING',
        `MCP server '${serverName}' is not running`,
      );
    }

    const entry = this.toolsByServerAndName.get(this.serverToolKey(serverName, toolName));
    if (!entry) {
      throw new McpAppError(
        404,
        'TOOL_NOT_FOUND',
        `Tool '${toolName}' not found on MCP server '${serverName}'`,
      );
    }

    if (!entry.visibleToApp) {
      throw new McpAppError(
        403,
        'TOOL_NOT_VISIBLE_TO_APP',
        `Tool '${toolName}' on MCP server '${serverName}' is not callable by MCP Apps`,
      );
    }

    const currentInFlight = this.inFlightAppCalls.get(serverName) ?? 0;
    if (currentInFlight >= MCP_APP_MAX_CONCURRENT_CALLS) {
      throw new McpAppError(
        429,
        'TOO_MANY_CONCURRENT_CALLS',
        `MCP server '${serverName}' exceeded maximum of ${MCP_APP_MAX_CONCURRENT_CALLS} concurrent app tool calls`,
      );
    }

    this.inFlightAppCalls.set(serverName, currentInFlight + 1);
    try {
      const result = await client.callTool(entry.toolName, args ?? {});
      return {
        ...(result.content !== undefined ? { content: result.content } : {}),
        ...(result.structuredContent !== undefined
          ? { structuredContent: result.structuredContent }
          : {}),
        ...(result.isError !== undefined ? { isError: result.isError } : {}),
        ...(result._meta !== undefined ? { _meta: result._meta } : {}),
      };
    } finally {
      const nextCount = Math.max(0, (this.inFlightAppCalls.get(serverName) ?? 1) - 1);
      if (nextCount === 0) {
        this.inFlightAppCalls.delete(serverName);
      } else {
        this.inFlightAppCalls.set(serverName, nextCount);
      }
    }
  }

  /** Execute a model-visible MCP tool by its qualified name. */
  public async callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<ToolResult> {
    const entry = this.tools.get(name);
    if (!entry || entry.visibleToModel === false) {
      const available = Array.from(this.tools.entries())
        .filter(([, e]) => e.visibleToModel !== false)
        .map(([k]) => k)
        .join(', ');
      return {
        toolCallId: '',
        isError: true,
        output: `Unknown MCP tool: '${name}'. Available: ${available}`,
        summary: `Unknown MCP tool ${name}`,
      };
    }

    const client = this.clients.get(entry.serverName);
    if (!client || !client.isRunning) {
      return {
        toolCallId: '',
        isError: true,
        output: `MCP server '${entry.serverName}' is not running. Please check the server configuration.`,
        summary: `Mcp server ${entry.serverName} offline`,
      };
    }

    try {
      const safeArgs = args ?? {};
      const result = await client.callTool(entry.toolName, safeArgs);
      const text = this.formatToolResult(result);
      let mcpUi: ToolResultMcpUi | undefined;

      if (entry.uiMeta.resourceUri) {
        const rawToolResult: McpAppToolCallResult = {
          ...(result.content !== undefined ? { content: result.content } : {}),
          ...(result.structuredContent !== undefined
            ? { structuredContent: result.structuredContent }
            : {}),
          ...(result.isError !== undefined ? { isError: result.isError } : {}),
          ...(result._meta !== undefined ? { _meta: result._meta } : {}),
        };
        const serializedBytes = Buffer.byteLength(JSON.stringify(rawToolResult), 'utf8');
        const resultTruncated = serializedBytes > MCP_APP_MAX_RESULT_BYTES;
        mcpUi = {
          serverName: entry.serverName,
          toolName: entry.toolName,
          qualifiedToolName: entry.definition.name,
          resourceUri: entry.uiMeta.resourceUri,
          title: entry.title || entry.toolName,
          ...(entry.uiMeta.entrypoints.length > 0
            ? { entrypoints: entry.uiMeta.entrypoints }
            : {}),
          toolInput: safeArgs,
          ...(resultTruncated
            ? { resultTruncated: true }
            : { toolResult: rawToolResult }),
        };
      }

      return {
        toolCallId: '',
        isError: result.isError === true,
        output: text,
        summary: `MCP ${entry.serverName}.${entry.toolName}`,
        ...(mcpUi ? { mcpUi } : {}),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        toolCallId: '',
        isError: true,
        output: `MCP tool '${entry.serverName}.${entry.toolName}' failed: ${message}`,
        summary: `Error invoking ${entry.serverName}.${entry.toolName}`,
      };
    }
  }

  /** Flatten an MCP tool result into a text-formatted ToolResult.output. */
  private formatToolResult(result: McpToolResult): string {
    const content = result.content as
      | Array<{ type: string; text?: string; data?: string } | string>
      | undefined;

    if (Array.isArray(content) && content.length > 0) {
      const parts = content.map((item) => {
        if (typeof item === 'string') return item;
        if (item.text) return item.text;
        if (item.type === 'image' && item.data) {
          return `[Image data (${item.data.length} bytes)]`;
        }
        return JSON.stringify(item);
      });
      return parts.filter(Boolean).join('\n');
    }

    if (result.structuredContent !== undefined) {
      return JSON.stringify(result.structuredContent, null, 2);
    }

    return JSON.stringify(result, null, 2);
  }

  /** Per-server connection status snapshot. */
  public getStatus(): McpServerStatus[] {
    const statuses: McpServerStatus[] = [];
    for (const [name, config] of this.configs) {
      const transport = resolveMcpServerTransport(config);
      const authStatus =
        transport === 'http'
          ? this.authChallenges.has(name)
            ? 'required'
            : this.oauthTokenProvider?.getAuthStatus?.(name)
          : undefined;

      if (config.disabled || this.disconnectedServers.has(name)) {
        statuses.push({
          name,
          transport,
          status: 'disconnected',
          toolCount: 0,
          ...(authStatus ? { authStatus } : {}),
        });
        continue;
      }

      const client = this.clients.get(name);
      if (client && client.isRunning) {
        const serverEntries = Array.from(this.tools.values()).filter((t) => t.serverName === name);
        statuses.push({
          name,
          transport,
          status: 'connected',
          toolCount: serverEntries.filter((t) => t.visibleToModel).length,
          appCount: serverEntries.filter((t) => Boolean(t.uiMeta.resourceUri)).length,
          ...(authStatus ? { authStatus } : {}),
        });
      } else if (this.authChallenges.has(name)) {
        const err = this.serverErrors.get(name) || (client ? client.getStderrTail() : undefined);
        statuses.push({
          name,
          transport,
          status: 'auth_required',
          toolCount: 0,
          authStatus: 'required',
          authChallenge: this.authChallenges.get(name),
          ...(err ? { error: err } : {}),
        });
      } else {
        const err = this.serverErrors.get(name) || (client ? client.getStderrTail() : undefined);
        statuses.push({
          name,
          transport,
          status: this.serverErrors.has(name) ? 'error' : (client ? 'disconnected' : 'error'),
          toolCount: 0,
          error: err || (client ? undefined : '連線失敗或未啟動'),
          ...(authStatus ? { authStatus } : {}),
        });
      }
    }
    return statuses;
  }

  /** Whether any MCP server is currently connected. */
  public get hasConnectedServers(): boolean {
    return this.clients.size > 0;
  }

  /** Shut down all child processes and clear the registry. */
  public async disconnectAll(): Promise<void> {
    const stops = Array.from(this.clients.values()).map((client) => client.stop());
    await Promise.allSettled(stops);
    this.clients.clear();
    this.configs.clear();
    this.tools.clear();
    this.toolsByServerAndName.clear();
    this.inFlightAppCalls.clear();
    this.serverErrors.clear();
    this.authChallenges.clear();
    this.disconnectedServers.clear();
    this.notifyAppsChanged();
  }
}