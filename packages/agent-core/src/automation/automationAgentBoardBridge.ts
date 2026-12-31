import {
  isLocalUrl,
  isUnsafeMetadataHost,
  type AutomationAgentBoardBoardInfo,
  type AutomationAgentBoardCatalog,
  type AutomationAgentBoardConfig,
  type AutomationAgentBoardGlobalStatus,
  type AutomationAgentBoardTemplateInfo,
  type AutomationAgentBoardTransport,
  type AutomationDefinition,
  type AutomationRunTrigger,
} from '@harni/types';
import type { McpServerManager } from '../mcp/mcpServerManager.js';
import { LocalOnlyModeError } from '../utils/localOnlyGuard.js';
import { redactSecrets } from '../utils/secretGuard.js';
import type { AutomationSecretVault } from './automationNotificationService.js';

export const AGENT_BOARD_TOKEN_SECRET_KEY = 'automation-agent-board-token';

export interface AgentBoardDispatchResult {
  ok: boolean;
  transport: AutomationAgentBoardTransport;
  taskId?: string;
  taskKey?: string;
  taskUrl?: string;
  errorReason?: string;
}

export type CustomAgentBoardDispatcher = (params: {
  automation: AutomationDefinition;
  runId: string;
  trigger: AutomationRunTrigger;
  config: AutomationAgentBoardConfig;
  token: string | null;
}) => Promise<AgentBoardDispatchResult>;

export interface AutomationAgentBoardBridgeOptions {
  mcpManager: McpServerManager;
  secretVault: AutomationSecretVault;
  getDefaultEndpointUrl?: () => string | null;
  localOnlyModeGetter?: () => boolean;
  fetchFn?: typeof fetch;
  customDispatcher?: CustomAgentBoardDispatcher;
}

const DISALLOWED_CONFIG_SECRET_KEYS = [
  'token',
  'apiKey',
  'api_key',
  'authToken',
  'auth_token',
  'secret',
  'authorization',
  'bearer',
] as const;

export function hasDisallowedAgentBoardSecretField(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  for (const key of DISALLOWED_CONFIG_SECRET_KEYS) {
    if (record[key] !== undefined && record[key] !== null && String(record[key]).trim() !== '') {
      return key;
    }
  }
  return null;
}

/**
 * Explicitly whitelists ONLY non-secret fields so board tokens can NEVER be saved
 * into AutomationDefinition or exported into .harni/automations.json.
 */
export function sanitizeAgentBoardConfig(
  raw?: AutomationAgentBoardConfig | null,
): AutomationAgentBoardConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const mode =
    raw.mode === 'board_only' || raw.mode === 'both' || raw.mode === 'disabled'
      ? raw.mode
      : 'disabled';
  const transport =
    raw.transport === 'mcp' || raw.transport === 'http' ? raw.transport : undefined;
  const priority =
    raw.priority === 'critical' ||
    raw.priority === 'high' ||
    raw.priority === 'medium' ||
    raw.priority === 'low'
      ? raw.priority
      : undefined;

  let templateVariables: Record<string, string> | undefined;
  if (raw.templateVariables && typeof raw.templateVariables === 'object' && !Array.isArray(raw.templateVariables)) {
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.templateVariables)) {
      if (typeof v === 'string' && k.trim()) {
        clean[k.trim()] = redactSecrets(v).text;
      }
    }
    if (Object.keys(clean).length > 0) {
      templateVariables = clean;
    }
  }

  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((t): t is string => typeof t === 'string').map((t) => t.trim()).filter(Boolean)
    : undefined;

  return {
    mode,
    ...(transport ? { transport } : {}),
    ...(typeof raw.mcpServerName === 'string' && raw.mcpServerName.trim()
      ? { mcpServerName: raw.mcpServerName.trim() }
      : {}),
    ...(typeof raw.endpointUrl === 'string' && raw.endpointUrl.trim()
      ? { endpointUrl: raw.endpointUrl.trim() }
      : {}),
    ...(typeof raw.boardIdOrSlug === 'string' && raw.boardIdOrSlug.trim()
      ? { boardIdOrSlug: raw.boardIdOrSlug.trim() }
      : {}),
    ...(typeof raw.templateId === 'string' && raw.templateId.trim()
      ? { templateId: raw.templateId.trim() }
      : {}),
    ...(templateVariables ? { templateVariables } : {}),
    ...(typeof raw.assignedAgentId === 'string' && raw.assignedAgentId.trim()
      ? { assignedAgentId: raw.assignedAgentId.trim() }
      : {}),
    ...(priority ? { priority } : {}),
    ...(tags && tags.length > 0 ? { tags } : {}),
    ...(typeof raw.requiresReview === 'boolean' ? { requiresReview: raw.requiresReview } : {}),
  };
}

function validateAgentBoardEndpoint(rawUrl: string, localOnlyMode?: boolean): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid Agent Board endpoint URL: '${rawUrl}'`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Agent Board endpoint URL must use http:// or https:// protocol');
  }
  if (isUnsafeMetadataHost(parsed.hostname)) {
    throw new Error(`Unsafe Agent Board endpoint host '${parsed.hostname}' is blocked`);
  }
  if (localOnlyMode && !isLocalUrl(parsed.toString())) {
    throw new LocalOnlyModeError({
      provider: 'agent-board',
      baseURL: parsed.toString(),
      purpose: 'Agent Board integration',
    });
  }
  return parsed;
}

function parseJsonFromMcpOutput(output: unknown): Record<string, unknown> | null {
  if (!output) return null;
  if (typeof output === 'object' && !Array.isArray(output)) {
    return output as Record<string, unknown>;
  }
  if (typeof output !== 'string') return null;
  try {
    const parsed = JSON.parse(output) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function mcpOutputToText(output: unknown): string {
  if (typeof output === 'string') return output;
  if (output === null || output === undefined) return '';
  try {
    return JSON.stringify(output);
  } catch {
    return String(output);
  }
}

export class AutomationAgentBoardBridge {
  private readonly mcpManager: McpServerManager;
  private readonly secretVault: AutomationSecretVault;
  private readonly getDefaultEndpointUrl: () => string | null;
  private readonly localOnlyModeGetter: () => boolean;
  private readonly fetchFn: typeof fetch;
  private readonly customDispatcher?: CustomAgentBoardDispatcher;

  constructor(options: AutomationAgentBoardBridgeOptions) {
    this.mcpManager = options.mcpManager;
    this.secretVault = options.secretVault;
    this.getDefaultEndpointUrl = options.getDefaultEndpointUrl ?? (() => null);
    this.localOnlyModeGetter = options.localOnlyModeGetter ?? (() => false);
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.customDispatcher = options.customDispatcher;
  }

  private findConnectedMcpServer(preferredName?: string): { serverName: string; createToolName: string } | null {
    const defs = this.mcpManager.getToolDefinitions();
    const candidates = defs.filter((d) => d.name.startsWith('mcp__') && d.name.endsWith('__create_task'));
    if (candidates.length === 0) return null;

    if (preferredName) {
      const sanitized = preferredName.replace(/[^A-Za-z0-9_-]/g, '_');
      const exact = candidates.find((c) => c.name === `mcp__${sanitized}__create_task`);
      if (exact) {
        return { serverName: sanitized, createToolName: exact.name };
      }
    }

    const defaultBoard = candidates.find((c) => c.name === 'mcp__agent-board__create_task');
    const chosen = defaultBoard ?? candidates[0]!;
    const match = /^mcp__([^_].*?)__create_task$/.exec(chosen.name);
    const serverName = match?.[1] ?? 'agent-board';
    return { serverName, createToolName: chosen.name };
  }

  public getGlobalStatus(): AutomationAgentBoardGlobalStatus {
    const mcp = this.findConnectedMcpServer();
    const defaultEndpointUrl = this.getDefaultEndpointUrl()?.trim() || undefined;
    const token = this.secretVault.getSecret(AGENT_BOARD_TOKEN_SECRET_KEY);
    return {
      mcpConnected: Boolean(mcp),
      ...(mcp ? { mcpServerName: mcp.serverName } : {}),
      httpEndpointConfigured: Boolean(defaultEndpointUrl),
      ...(defaultEndpointUrl ? { defaultEndpointUrl } : {}),
      tokenConfigured: Boolean(token),
      ...(token ? { maskedToken: this.secretVault.maskSecret(token) } : {}),
    };
  }

  private async callHttpJsonRpc(
    endpointUrl: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const validated = validateAgentBoardEndpoint(endpointUrl, this.localOnlyModeGetter());
    const token = this.secretVault.getSecret(AGENT_BOARD_TOKEN_SECRET_KEY);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await this.fetchFn(validated.toString(), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: `harni_${Date.now()}`,
        method: 'tools/call',
        params: {
          name: toolName,
          arguments: args,
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      throw new Error(`Agent Board HTTP ${res.status}`);
    }
    const json = (await res.json()) as Record<string, unknown>;
    if (json.error && typeof json.error === 'object') {
      const errObj = json.error as Record<string, unknown>;
      throw new Error(
        typeof errObj.message === 'string' ? errObj.message : 'Agent Board JSON-RPC error',
      );
    }
    const result = json.result as Record<string, unknown> | undefined;
    if (!result) return {};
    if (result.isError === true) {
      const content = Array.isArray(result.content) ? result.content : [];
      const firstText = content.find(
        (c): c is { type: string; text: string } =>
          typeof c === 'object' && c !== null && typeof (c as Record<string, unknown>).text === 'string',
      );
      throw new Error(firstText?.text || 'Agent Board tool returned an error');
    }
    if (result.structuredContent && typeof result.structuredContent === 'object') {
      return result.structuredContent as Record<string, unknown>;
    }
    const content = Array.isArray(result.content) ? result.content : [];
    const firstText = content.find(
      (c): c is { type: string; text: string } =>
        typeof c === 'object' && c !== null && typeof (c as Record<string, unknown>).text === 'string',
    );
    if (firstText) {
      const parsed = parseJsonFromMcpOutput(firstText.text);
      if (parsed) return parsed;
    }
    return result;
  }

  public async discover(options?: {
    transport?: AutomationAgentBoardTransport;
    mcpServerName?: string;
    endpointUrl?: string;
  }): Promise<AutomationAgentBoardCatalog> {
    const boards: AutomationAgentBoardBoardInfo[] = [];
    const templates: AutomationAgentBoardTemplateInfo[] = [];
    try {
      const mcp = this.findConnectedMcpServer(options?.mcpServerName);
      const endpointUrl = options?.endpointUrl?.trim() || this.getDefaultEndpointUrl()?.trim();
      const useHttp =
        options?.transport === 'http' || (!mcp && Boolean(endpointUrl));

      if (useHttp && endpointUrl) {
        const boardRes = await this.callHttpJsonRpc(endpointUrl, 'list_boards', {});
        const rawBoards = Array.isArray(boardRes.boards) ? boardRes.boards : [];
        for (const item of rawBoards) {
          if (item && typeof item === 'object') {
            const b = item as Record<string, unknown>;
            if (typeof b.id === 'string' && typeof b.slug === 'string' && typeof b.name === 'string') {
              boards.push({ id: b.id, slug: b.slug, name: b.name });
            }
          }
        }
        try {
          const tplRes = await this.callHttpJsonRpc(endpointUrl, 'list_task_templates', {});
          const rawTemplates = Array.isArray(tplRes.templates) ? tplRes.templates : [];
          for (const item of rawTemplates) {
            if (item && typeof item === 'object') {
              const t = item as Record<string, unknown>;
              if (typeof t.id === 'string' && typeof t.name === 'string') {
                templates.push({
                  id: t.id,
                  name: t.name,
                  ...(typeof t.board_id === 'string' ? { boardId: t.board_id } : {}),
                });
              }
            }
          }
        } catch {
          // Template discovery is optional
        }
        return { boards, templates };
      }

      if (mcp) {
        const boardCall = await this.mcpManager.callTool(
          `mcp__${mcp.serverName}__list_boards`,
          {},
        );
        if (!boardCall.isError) {
          const parsed = parseJsonFromMcpOutput(boardCall.output);
          const rawBoards = parsed && Array.isArray(parsed.boards) ? parsed.boards : [];
          for (const item of rawBoards) {
            if (item && typeof item === 'object') {
              const b = item as Record<string, unknown>;
              if (typeof b.id === 'string' && typeof b.slug === 'string' && typeof b.name === 'string') {
                boards.push({ id: b.id, slug: b.slug, name: b.name });
              }
            }
          }
        }
        const tplCall = await this.mcpManager.callTool(
          `mcp__${mcp.serverName}__list_task_templates`,
          {},
        );
        if (!tplCall.isError) {
          const parsed = parseJsonFromMcpOutput(tplCall.output);
          const rawTemplates = parsed && Array.isArray(parsed.templates) ? parsed.templates : [];
          for (const item of rawTemplates) {
            if (item && typeof item === 'object') {
              const t = item as Record<string, unknown>;
              if (typeof t.id === 'string' && typeof t.name === 'string') {
                templates.push({
                  id: t.id,
                  name: t.name,
                  ...(typeof t.board_id === 'string' ? { boardId: t.board_id } : {}),
                });
              }
            }
          }
        }
        return { boards, templates };
      }

      return {
        boards: [],
        templates: [],
        error: 'No connected Agent Board MCP server or HTTP endpoint configured.',
      };
    } catch (err) {
      return {
        boards: [],
        templates: [],
        error: redactSecrets(err instanceof Error ? err.message : String(err)).text,
      };
    }
  }

  public async createTaskForRun(
    automation: AutomationDefinition,
    runId: string,
    trigger: AutomationRunTrigger,
  ): Promise<AgentBoardDispatchResult> {
    const config = sanitizeAgentBoardConfig(automation.agentBoard);
    const preferredTransport: AutomationAgentBoardTransport =
      config?.transport ?? (this.findConnectedMcpServer(config?.mcpServerName) ? 'mcp' : 'http');

    if (!config || config.mode === 'disabled') {
      return {
        ok: false,
        transport: preferredTransport,
        errorReason: 'Agent Board integration is disabled',
      };
    }

    if (!config.boardIdOrSlug && !config.templateId) {
      return {
        ok: false,
        transport: preferredTransport,
        errorReason: 'Agent Board requires either boardIdOrSlug or templateId',
      };
    }

    if (this.customDispatcher) {
      try {
        const token = this.secretVault.getSecret(AGENT_BOARD_TOKEN_SECRET_KEY);
        return await this.customDispatcher({ automation, runId, trigger, config, token });
      } catch (err) {
        return {
          ok: false,
          transport: preferredTransport,
          errorReason: redactSecrets(err instanceof Error ? err.message : String(err)).text,
        };
      }
    }

    const idempotencyKey = `auto_${automation.id}_${runId}`.slice(0, 128);
    const safeTitle = `[Auto] ${automation.name} (${runId})`;
    const safeDescription = [
      `Triggered by Harni automation '${automation.name}' (${automation.id}).`,
      `Trigger: ${trigger} | Run ID: ${runId}`,
      '',
      redactSecrets(automation.prompt).text,
    ].join('\n');

    const toolName = config.templateId ? 'create_task_from_template' : 'create_task';
    const toolArgs: Record<string, unknown> = config.templateId
      ? {
          template_id: config.templateId,
          variables: config.templateVariables ?? {},
          title_override: safeTitle,
          description_override: safeDescription,
          status: 'ready',
          priority: config.priority ?? 'medium',
          idempotency_key: idempotencyKey,
          ...(config.assignedAgentId ? { assigned_agent_id: config.assignedAgentId } : {}),
        }
      : {
          board_id_or_slug: config.boardIdOrSlug,
          title: safeTitle,
          description: safeDescription,
          status: 'ready',
          priority: config.priority ?? 'medium',
          requires_review: config.requiresReview ?? true,
          tags: config.tags ?? ['automation'],
          idempotency_key: idempotencyKey,
          ...(config.assignedAgentId ? { assigned_agent_id: config.assignedAgentId } : {}),
        };

    try {
      if (preferredTransport === 'mcp') {
        const mcp = this.findConnectedMcpServer(config.mcpServerName);
        if (!mcp) {
          return {
            ok: false,
            transport: 'mcp',
            errorReason: 'Agent Board MCP server is not connected',
          };
        }
        const qualified = `mcp__${mcp.serverName}__${toolName}`;
        const callRes = await this.mcpManager.callTool(qualified, toolArgs);
        if (callRes.isError) {
          return {
            ok: false,
            transport: 'mcp',
            errorReason: redactSecrets(mcpOutputToText(callRes.output) || 'MCP create_task failed').text.slice(0, 300),
          };
        }
        const parsed = parseJsonFromMcpOutput(callRes.output);
        const taskObj =
          parsed && typeof parsed.task === 'object' && parsed.task !== null
            ? (parsed.task as Record<string, unknown>)
            : parsed;
        const taskId = typeof taskObj?.id === 'string' ? taskObj.id : undefined;
        const taskKey = typeof taskObj?.key === 'string' ? taskObj.key : undefined;
        return {
          ok: true,
          transport: 'mcp',
          ...(taskId ? { taskId } : {}),
          ...(taskKey ? { taskKey } : {}),
        };
      }

      const endpointUrl = config.endpointUrl?.trim() || this.getDefaultEndpointUrl()?.trim();
      if (!endpointUrl) {
        return {
          ok: false,
          transport: 'http',
          errorReason: 'Agent Board HTTP endpoint URL is not configured',
        };
      }

      const parsed = await this.callHttpJsonRpc(endpointUrl, toolName, toolArgs);
      const taskObj =
        parsed && typeof parsed.task === 'object' && parsed.task !== null
          ? (parsed.task as Record<string, unknown>)
          : parsed;
      const taskId = typeof taskObj?.id === 'string' ? taskObj.id : undefined;
      const taskKey = typeof taskObj?.key === 'string' ? taskObj.key : undefined;
      const taskUrl = typeof taskObj?.url === 'string' ? taskObj.url : undefined;
      return {
        ok: true,
        transport: 'http',
        ...(taskId ? { taskId } : {}),
        ...(taskKey ? { taskKey } : {}),
        ...(taskUrl ? { taskUrl } : {}),
      };
    } catch (err) {
      return {
        ok: false,
        transport: preferredTransport,
        errorReason: redactSecrets(err instanceof Error ? err.message : String(err)).text.slice(0, 300),
      };
    }
  }
}
