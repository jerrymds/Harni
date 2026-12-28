import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import {
  normalizeOsSandboxConfig,
  type AppLocale,
  type ChatMessage,
  type HarnessExperience,
  type LLMProviderType,
  type ModelQuotaResponse,
  type NormalizedOsSandboxConfig,
  type OsSandboxConfig,
  type SubagentDefinition,
  type SubagentInstanceInfo,
  type SubagentModelTier,
  type SubagentStatus,
  type ToolCallRequest,
} from '@harni/types';
import { DynamicSubagentHarness } from '../harness/dynamicSubagentHarness.js';
import type { McpServerManager } from '../mcp/mcpServerManager.js';
import { AGY_ACP_SESSION_POOL } from '../providers/agyAcpSession.js';
import { AntigravityProvider } from '../providers/antigravityProvider.js';
import { HARNI_ACP_MCP_BRIDGE } from '../providers/harniAcpMcpBridge.js';
import { ProviderFactory } from '../providers/providerFactory.js';
import type { SkillRegistry } from '../skills/skillRegistry.js';
import type { GitCheckpointService } from '../git/gitCheckpointService.js';
import { AskQuestionTool } from '../tools/askQuestion.js';
import { DefineSubagentTool } from '../tools/defineSubagent.js';
import { ExecuteCommandTool } from '../tools/executeCommand.js';
import { InvokeSubagentTool } from '../tools/invokeSubagent.js';
import { ListFilesTool } from '../tools/listFiles.js';
import { ManageSubagentsTool } from '../tools/manageSubagents.js';
import { ReadFileTool } from '../tools/readFile.js';
import { ReplaceFileContentTool } from '../tools/replaceFileContent.js';
import { SearchFilesTool } from '../tools/searchFiles.js';
import { SendMessageTool } from '../tools/sendMessage.js';
import { SwarmTool } from '../tools/swarm.js';
import { SwarmWaitTool } from '../tools/swarmWait.js';
import { ToolRegistry } from '../tools/toolRegistry.js';
import { isMutatingNativeTool, resolveCanonicalToolName } from '../tools/toolAdapter.js';
import { UseSkillTool } from '../tools/useSkill.js';
import { WriteFileTool } from '../tools/writeFile.js';
import { MemorySearchTool } from '../tools/memorySearch.js';
import { MemorySaveTool } from '../tools/memorySave.js';
import { MemoryForgetTool } from '../tools/memoryForget.js';
import type { MemoryService } from '../memory/memoryService.js';
import type { DecisionService } from '../decision/decisionService.js';
import {
  auditAndRevertOutOfScopeChanges,
  hasActiveFileScope,
} from '../utils/fileScopeGuard.js';
import { assertLocalOnlyAllowed } from '../utils/localOnlyGuard.js';
import { SubagentInstance } from './subagentInstance.js';
import { SubagentRegistry } from './subagentRegistry.js';
import type {
  SpawnSubagentParams,
  SubagentExecutionResult,
} from './subagentTypes.js';

export interface SubagentManagerConfig {
  workspaceRoot: string;
  mainWorkspaceRoot?: string;
  defaultProvider?: LLMProviderType;
  defaultModel?: string;
  locale?: AppLocale;
  apiKey?: string;
  baseURL?: string;
  maxDepth?: number;
  maxConcurrent?: number;
  maxRateLimitRetries?: number;
  rateLimitBaseDelayMs?: number;
  modelTierMap?: Partial<Record<SubagentModelTier, string>>;
  gitCheckpointService?: GitCheckpointService;
  mcpManager?: McpServerManager;
  skillRegistry?: SkillRegistry;
  dynamicHarnessEnabled?: boolean;
  getExperiencesForPrompt?: (
    query: string,
    workspaceRoot: string,
    sessionId?: string,
  ) => Promise<HarnessExperience[]>;
  executeTerminalCommand?: (
    command: string,
    cwd?: string,
    onData?: (data: string) => void,
  ) => Promise<{ exitCode: number; output: string }>;
  requestToolApproval?: (
    sessionId: string,
    request: ToolCallRequest & { subagentId: string; subagentRole: string },
    signal?: AbortSignal,
    options?: { force?: boolean },
  ) => Promise<{ approved: boolean; feedback?: string }>;
  askUserQuestion?: (
    sessionId: string,
    params: {
      question: string;
      options?: string[];
      isMultiSelect?: boolean;
      allowCustomInput?: boolean;
      subagentId: string;
      subagentRole: string;
    },
    signal?: AbortSignal,
  ) => Promise<{ answers: string[]; customInput?: string }>;
  pluginManager?: import('../plugins/pluginManager.js').WorkflowPluginManager;
  memoryService?: MemoryService;
  decisionService?: DecisionService;
  getAvailableModelsWithQuota?: () => Promise<ModelQuotaResponse | null>;
  localOnlyMode?: boolean;
  osSandboxConfig?: Partial<OsSandboxConfig>;
}

export class SubagentManager extends EventEmitter {
  private registry: SubagentRegistry;
  private instances = new Map<string, SubagentInstance>();
  private externalSubagents = new Map<string, SubagentInstanceInfo>();
  private instanceParams = new Map<string, SpawnSubagentParams>();
  private executionPromises = new Map<string, Promise<SubagentExecutionResult>>();
  private resumingIds = new Set<string>();
  private workspaceRoot: string;
  private mainWorkspaceRoot?: string;
  private defaultProvider: LLMProviderType;
  private defaultModel?: string;
  private defaultLocale?: AppLocale;
  private apiKey?: string;
  private baseURL?: string;
  private maxDepth: number;
  private maxConcurrent: number;
  private maxRateLimitRetries: number;
  private rateLimitBaseDelayMs: number;
  private activeCount = 0;
  private waitingQueue: Array<() => void> = [];
  private gitCheckpointService?: GitCheckpointService;
  private mcpManager?: McpServerManager;
  private skillRegistry?: SkillRegistry;
  private dynamicHarnessEnabled: boolean;
  private autoApprove: boolean = false;
  private localOnlyMode: boolean = false;
  private osSandboxConfig: NormalizedOsSandboxConfig;
  private pluginManager?: import('../plugins/pluginManager.js').WorkflowPluginManager;
  private memoryService?: MemoryService;
  private decisionService?: DecisionService;
  private getAvailableModelsWithQuota?: () => Promise<ModelQuotaResponse | null>;
  private getExperiencesForPrompt?: (
    query: string,
    workspaceRoot: string,
    sessionId?: string,
  ) => Promise<HarnessExperience[]>;
  private executeTerminalCommand?: (
    command: string,
    cwd?: string,
    onData?: (data: string) => void,
  ) => Promise<{ exitCode: number; output: string }>;
  private requestToolApproval?: (
    sessionId: string,
    request: ToolCallRequest & { subagentId: string; subagentRole: string },
    signal?: AbortSignal,
    options?: { force?: boolean },
  ) => Promise<{ approved: boolean; feedback?: string }>;
  private askUserQuestion?: (
    sessionId: string,
    params: {
      question: string;
      options?: string[];
      isMultiSelect?: boolean;
      allowCustomInput?: boolean;
      subagentId: string;
      subagentRole: string;
    },
    signal?: AbortSignal,
  ) => Promise<{ answers: string[]; customInput?: string }>;

  constructor(config: SubagentManagerConfig) {
    super();
    this.workspaceRoot = config.workspaceRoot;
    this.mainWorkspaceRoot = config.mainWorkspaceRoot;
    this.defaultProvider = config.defaultProvider ?? 'anthropic';
    this.defaultModel = config.defaultModel;
    this.defaultLocale = config.locale;
    this.apiKey = config.apiKey;
    this.baseURL = config.baseURL;
    this.maxDepth = config.maxDepth ?? 2;
    this.maxConcurrent = config.maxConcurrent ?? 3;
    this.maxRateLimitRetries = config.maxRateLimitRetries ?? 2;
    this.rateLimitBaseDelayMs = config.rateLimitBaseDelayMs ?? 1000;
    this.dynamicHarnessEnabled = config.dynamicHarnessEnabled ?? true;
    this.localOnlyMode = Boolean(config.localOnlyMode);
    this.osSandboxConfig = normalizeOsSandboxConfig(config.osSandboxConfig);
    this.getExperiencesForPrompt = config.getExperiencesForPrompt;
    this.gitCheckpointService = config.gitCheckpointService;
    this.mcpManager = config.mcpManager;
    this.skillRegistry = config.skillRegistry;
    this.executeTerminalCommand = config.executeTerminalCommand;
    this.requestToolApproval = config.requestToolApproval;
    this.askUserQuestion = config.askUserQuestion;
    this.pluginManager = config.pluginManager;
    this.memoryService = config.memoryService;
    this.decisionService = config.decisionService;
    this.getAvailableModelsWithQuota = config.getAvailableModelsWithQuota;
    this.registry = new SubagentRegistry(true);
    if (config.modelTierMap) {
      this.registry.setModelTierMap(config.modelTierMap);
    }
  }

  public getPluginManager(): import('../plugins/pluginManager.js').WorkflowPluginManager | undefined {
    return this.pluginManager;
  }

  public setPluginManager(
    pluginManager?: import('../plugins/pluginManager.js').WorkflowPluginManager,
  ): void {
    this.pluginManager = pluginManager;
  }

  public getMemoryService(): MemoryService | undefined {
    return this.memoryService;
  }

  public setMemoryService(memoryService?: MemoryService): void {
    this.memoryService = memoryService;
  }

  public setDecisionService(service?: DecisionService): void {
    this.decisionService = service;
  }

  public setQuotaProvider(fn?: () => Promise<ModelQuotaResponse | null>): void {
    this.getAvailableModelsWithQuota = fn;
  }

  public getRegistry(): SubagentRegistry {
    return this.registry;
  }

  public setModelTierMap(map: Partial<Record<SubagentModelTier, string>>): void {
    this.registry.setModelTierMap(map);
  }

  public getModelTierMap(): Partial<Record<SubagentModelTier, string>> {
    return this.registry.getModelTierMap();
  }

  public setWorkspaceRoot(newRoot: string): void {
    this.workspaceRoot = newRoot;
    this.mainWorkspaceRoot = newRoot;
  }

  public setDynamicHarnessEnabled(enabled: boolean): void {
    this.dynamicHarnessEnabled = enabled;
  }

  public getDynamicHarnessEnabled(): boolean {
    return this.dynamicHarnessEnabled;
  }

  public setAutoApprove(enabled: boolean): void {
    this.autoApprove = enabled;
  }

  public setLocalOnlyMode(enabled: boolean): void {
    this.localOnlyMode = Boolean(enabled);
  }

  public isLocalOnlyMode(): boolean {
    return this.localOnlyMode;
  }

  public setOsSandboxConfig(config: Partial<OsSandboxConfig>): void {
    this.osSandboxConfig = normalizeOsSandboxConfig(config);
  }

  public getOsSandboxConfig(): NormalizedOsSandboxConfig {
    return {
      ...this.osSandboxConfig,
      allowedDomains: [...this.osSandboxConfig.allowedDomains],
      additionalWritablePaths: [...this.osSandboxConfig.additionalWritablePaths],
      deniedReadPaths: [...this.osSandboxConfig.deniedReadPaths],
    };
  }

  public setMaxConcurrent(max: number): void {
    if (max > 0) {
      this.maxConcurrent = max;
      this.processQueue();
    }
  }

  public getMaxConcurrent(): number {
    return this.maxConcurrent;
  }

  private async acquireConcurrencySlot(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) {
      return false;
    }
    if (this.activeCount < this.maxConcurrent) {
      this.activeCount++;
      return true;
    }

    return new Promise<boolean>((resolve) => {
      let settled = false;

      const proceed = () => {
        if (settled) return;
        settled = true;
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
        this.activeCount++;
        resolve(true);
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        const idx = this.waitingQueue.indexOf(proceed);
        if (idx !== -1) {
          this.waitingQueue.splice(idx, 1);
        }
        signal?.removeEventListener('abort', onAbort);
        resolve(false);
      };

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.waitingQueue.push(proceed);
    });
  }

  private releaseConcurrencySlot(): void {
    this.activeCount = Math.max(0, this.activeCount - 1);
    this.processQueue();
  }

  private processQueue(): void {
    while (this.activeCount < this.maxConcurrent && this.waitingQueue.length > 0) {
      const next = this.waitingQueue.shift();
      if (next) {
        next();
      }
    }
  }

  public getInstance(id: string): SubagentInstance | undefined {
    return this.instances.get(id);
  }

  public getInstanceByAlias(sessionId: string, alias: string): SubagentInstance | undefined {
    const lower = alias.toLowerCase();
    for (const inst of this.instances.values()) {
      if (inst.sessionId === sessionId && inst.alias?.toLowerCase() === lower) {
        return inst;
      }
    }
    return undefined;
  }

  public resolveForkMessages(
    sessionId: string,
    source: string,
    getSessionMessages?: () => ChatMessage[],
  ): ChatMessage[] | undefined {
    const trimmed = source.trim();
    if (!trimmed) return undefined;
    if (trimmed.toLowerCase() === 'coordinator') {
      return getSessionMessages ? getSessionMessages() : undefined;
    }
    const byId = this.instances.get(trimmed);
    if (byId && byId.sessionId === sessionId) {
      return byId.getMessages();
    }
    const byAlias = this.getInstanceByAlias(sessionId, trimmed);
    if (byAlias) {
      return byAlias.getMessages();
    }
    return undefined;
  }

  public deliverSwarmMessage(subagentId: string, content: string): boolean {
    const inst = this.instances.get(subagentId);
    if (!inst || inst.getStatus() === 'cancelled') return false;
    const queued = inst.enqueueMessage(content, false);
    if (!queued) return false;

    if (
      !inst.isRunning() &&
      !this.resumingIds.has(subagentId) &&
      (inst.getStatus() === 'completed' || inst.getStatus() === 'idle')
    ) {
      void this.resumeSubagent(subagentId);
    }
    return true;
  }

  private async resumeSubagent(subagentId: string): Promise<SubagentExecutionResult | undefined> {
    const instance = this.instances.get(subagentId);
    const storedParams = this.instanceParams.get(subagentId);
    if (!instance || !storedParams) return undefined;
    if (
      instance.getStatus() === 'cancelled' ||
      instance.isRunning() ||
      this.resumingIds.has(subagentId)
    ) {
      return undefined;
    }

    this.resumingIds.add(subagentId);
    const resumeParams: SpawnSubagentParams = {
      ...storedParams,
      background: true,
    };
    const resumePromise = this.executeManagedInstance(subagentId, instance, resumeParams);
    this.executionPromises.set(subagentId, resumePromise);
    try {
      return await resumePromise;
    } finally {
      if (this.executionPromises.get(subagentId) === resumePromise) {
        this.resumingIds.delete(subagentId);
      }
    }
  }

  public upsertExternalSubagent(info: {
    id: string;
    sessionId: string;
    parentId: string;
    typeName?: string;
    role?: string;
    prompt?: string;
    model?: string;
    status: SubagentStatus;
    result?: string;
    error?: string;
    toolCallCount?: number;
    currentToolSummary?: string;
  }): SubagentInstanceInfo {
    const existing = this.externalSubagents.get(info.id);
    const now = Date.now();
    const isTerminal =
      info.status === 'completed' || info.status === 'error' || info.status === 'cancelled';

    const next: SubagentInstanceInfo = {
      id: info.id,
      parentId: info.parentId,
      sessionId: info.sessionId,
      typeName: info.typeName || existing?.typeName || 'self',
      role: info.role || existing?.role || 'Subagent',
      prompt: info.prompt || existing?.prompt || '',
      status: info.status,
      model: info.model ?? existing?.model,
      depth: existing?.depth ?? 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      completedAt: isTerminal ? (existing?.completedAt ?? now) : undefined,
      result: info.result ?? existing?.result,
      error: info.error ?? existing?.error,
      toolCallCount: info.toolCallCount ?? existing?.toolCallCount ?? 0,
      currentToolSummary: isTerminal
        ? undefined
        : (info.currentToolSummary ?? existing?.currentToolSummary),
    };

    this.externalSubagents.set(info.id, next);

    if (!existing) {
      this.emit('subagent:spawned', {
        sessionId: next.sessionId,
        subagent: next,
      });
      if (isTerminal) {
        this.emit('subagent:completed', {
          sessionId: next.sessionId,
          subagentId: next.id,
          status: next.status,
          result: next.result || next.error || 'Subagent execution finished.',
          error: next.error,
          durationMs: (next.completedAt ?? now) - next.createdAt,
          role: next.role,
        });
      } else if (next.status !== 'pending') {
        this.emit('subagent:status', {
          sessionId: next.sessionId,
          subagentId: next.id,
          status: next.status,
          error: next.error,
        });
      }
    } else if (existing.status !== next.status) {
      this.emit('subagent:status', {
        sessionId: next.sessionId,
        subagentId: next.id,
        status: next.status,
        error: next.error,
      });
      if (isTerminal) {
        this.emit('subagent:completed', {
          sessionId: next.sessionId,
          subagentId: next.id,
          status: next.status,
          result: next.result || next.error || 'Subagent execution finished.',
          error: next.error,
          durationMs: (next.completedAt ?? now) - next.createdAt,
          role: next.role,
        });
      }
    }

    return next;
  }

  public getInstancesBySession(sessionId: string): SubagentInstanceInfo[] {
    const list: SubagentInstanceInfo[] = [];
    for (const inst of this.instances.values()) {
      if (inst.sessionId === sessionId) {
        list.push(inst.getInfo());
      }
    }
    for (const ext of this.externalSubagents.values()) {
      if (ext.sessionId === sessionId) {
        list.push({ ...ext });
      }
    }
    return list;
  }

  public getAllInstances(): SubagentInstanceInfo[] {
    return [
      ...Array.from(this.instances.values()).map((inst) => inst.getInfo()),
      ...Array.from(this.externalSubagents.values()).map((ext) => ({ ...ext })),
    ];
  }

  public defineSubagent(definition: SubagentDefinition): void {
    this.registry.register(definition);
  }

  public isReadOnlyType(typeName: string): boolean {
    const def = this.registry.get(typeName);
    if (!def || def.enableWriteTools !== false) {
      return false;
    }
    const allowedCanonical = def.allowedTools?.map((t) =>
      resolveCanonicalToolName(t),
    );
    return (
      !allowedCanonical ||
      (!allowedCanonical.includes('run_command') &&
        !allowedCanonical.includes('write_file') &&
        !allowedCanonical.includes('edit_file'))
    );
  }

  public async loadWorkspaceHarnirules(workspaceRoot?: string): Promise<number> {
    const root = workspaceRoot || this.workspaceRoot;
    return await this.registry.loadFromWorkspace(root);
  }

  /**
   * Spawn and execute one or more subagents in parallel with concurrency limit
   */
  public async spawnSubagents(
    subagents: SpawnSubagentParams[],
  ): Promise<SubagentExecutionResult[]> {
    // 1. Create instances and emit subagent:spawned immediately so UI sees all pending subagents
    type CreatedItem =
      | { ok: true; instance: SubagentInstance; params: SpawnSubagentParams; subagentId: string }
      | { ok: false; error: Error; params: SpawnSubagentParams };

    const created: CreatedItem[] = await Promise.all(
      subagents.map(async (params) => {
        const depth = params.depth ?? 1;
        if (depth > this.maxDepth) {
          return {
            ok: false,
            error: new Error(
              `Subagent depth limit exceeded (current depth: ${depth}, max depth: ${this.maxDepth}). Orchestration recursion stopped.`,
            ),
            params,
          };
        }

        let resolvedTypeName = params.typeName;
        let definition = this.registry.get(resolvedTypeName);

        if (!definition) {
          definition =
            this.registry.get('self') ||
            {
              name: resolvedTypeName,
              description: `Dynamic subagent ${resolvedTypeName}`,
              role: params.role,
              systemPrompt: `You are a specialized subagent for ${params.role}. Complete the assigned task.`,
              maxTurns: 15,
            };
        }

        const subagentId = `sub_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
        const workspace = params.workspaceRoot || this.workspaceRoot;

        let effectiveDefinition: SubagentDefinition = definition;
        if (this.dynamicHarnessEnabled) {
          let experiences: HarnessExperience[] | undefined;
          if (this.getExperiencesForPrompt && params.prompt) {
            try {
              experiences = await this.getExperiencesForPrompt(params.prompt, workspace, params.sessionId);
            } catch {
              experiences = undefined;
            }
          }

          const effectiveRole = params.role || definition.role || definition.name;
          const isDynamicOrSelf = !this.registry.has(resolvedTypeName) || resolvedTypeName === 'self';
          const hasExplicitAllowedTools = Array.isArray(definition.allowedTools);
          const skipIntentPruning = hasExplicitAllowedTools && !isDynamicOrSelf;

          const availableToolsForTailor =
            isDynamicOrSelf && !hasExplicitAllowedTools
              ? [
                  ...DynamicSubagentHarness.DEFAULT_AVAILABLE_TOOLS,
                  'memory_search',
                  ...(definition.enableSubagentTools ? ['memory_save', 'memory_forget'] : []),
                ]
              : undefined;

          const tailored = await DynamicSubagentHarness.tailorAsync({
            taskPrompt: params.prompt,
            role: effectiveRole,
            baseDefinition: definition,
            availableTools: availableToolsForTailor,
            experiences,
            skipIntentPruning,
            decisionService: this.decisionService,
            sessionId: params.sessionId,
            taskId: params.parentId,
          });

          effectiveDefinition = {
            ...definition,
            systemPrompt: tailored.systemPrompt,
            allowedTools:
              hasExplicitAllowedTools || isDynamicOrSelf
                ? tailored.prunedTools
                : definition.allowedTools,
          };
        }

        // Restrict tools based on definition
        const subagentToolRegistry = this.createScopedToolRegistry(
          effectiveDefinition,
          params.swarmEnabled,
        );

        let resolvedInitialMessages = params.initialMessages;
        if (!resolvedInitialMessages && params.fork) {
          resolvedInitialMessages = this.resolveForkMessages(
            params.sessionId,
            params.fork,
            params.getSessionMessages,
          );
          if (!resolvedInitialMessages) {
            return {
              ok: false,
              error: new Error(`Fork source '${params.fork}' was not found or has no conversation history.`),
              params,
            };
          }
        }

        const effectiveProvider = params.provider || this.defaultProvider;
        const effectiveBaseURL = params.baseURL || this.baseURL;
        const effectiveLocalOnlyMode = params.localOnlyMode ?? this.localOnlyMode;
        if (!params.customProvider) {
          try {
            assertLocalOnlyAllowed({
              localOnlyMode: effectiveLocalOnlyMode,
              provider: effectiveProvider,
              baseURL: effectiveBaseURL,
              purpose: 'subagent',
            });
          } catch (err: unknown) {
            return {
              ok: false,
              error: err instanceof Error ? err : new Error(String(err)),
              params,
            };
          }
        }
        const mergedTierMap =
          params.modelTierMap !== undefined
            ? { ...this.registry.getModelTierMap(), ...params.modelTierMap }
            : undefined;
        const resolvedModel = this.registry.resolveModel({
          explicitModel: params.model,
          definition: effectiveDefinition,
          provider: effectiveProvider,
          parentModel: params.parentModel || this.defaultModel,
          customTierMap: mergedTierMap,
        });

        const roleLabel = params.role || effectiveDefinition.role || effectiveDefinition.name;
        const allowedCanonical = effectiveDefinition.allowedTools?.map((t) =>
          resolveCanonicalToolName(t),
        );
        const isReadOnlySubagent =
          effectiveDefinition.enableWriteTools === false &&
          (!allowedCanonical ||
            (!allowedCanonical.includes('run_command') &&
              !allowedCanonical.includes('write_file') &&
              !allowedCanonical.includes('edit_file')));
        if (params.callerIsReadOnly) {
          if (params.isolation && params.isolation !== 'inherit') {
            return {
              ok: false,
              error: new Error(
                `Read-only agent cannot spawn isolated workspace ('${params.isolation}') for subagent '${roleLabel}'.`,
              ),
              params,
            };
          }
          if (!isReadOnlySubagent) {
            return {
              ok: false,
              error: new Error(
                `Read-only agent cannot spawn writable or command-executing subagent type '${resolvedTypeName}'.`,
              ),
              params,
            };
          }
        }
        let createdInstance: SubagentInstance | undefined;

        // Create provider for subagent
        const provider =
          params.customProvider ||
          ProviderFactory.create(effectiveProvider, {
            apiKey: params.apiKey || this.apiKey,
            baseURL: params.baseURL || this.baseURL,
            model: resolvedModel,
            thinkingDepth: params.thinkingDepth,
            workspaceRoot: workspace,
            anthropicOAuth: params.anthropicOAuth,
            openaiOAuth: params.openaiOAuth,
            openaiAccountId: params.openaiAccountId,
            localOnlyMode: effectiveLocalOnlyMode,
            sessionId: params.sessionId,
            subagentId,
            autoApprove: isReadOnlySubagent ? false : this.autoApprove,
            executeAcpTool: async (name, args, meta) => {
              if (!createdInstance) {
                return {
                  toolCallId: meta.toolCallId,
                  isError: true,
                  output: 'Subagent instance is not initialized yet.',
                  summary: 'Subagent not ready',
                };
              }
              return await createdInstance.executeExternalToolCall(name, args, meta);
            },
            requestApproval:
              isReadOnlySubagent || this.requestToolApproval
                ? async (req) => {
                    if (isReadOnlySubagent && isMutatingNativeTool(req.name)) {
                      return {
                        approved: false,
                        feedback: `Tool '${req.name}' is not permitted for read-only subagent '${roleLabel}'.`,
                      };
                    }
                    if (this.autoApprove) {
                      return { approved: true };
                    }
                    if (this.requestToolApproval) {
                      return await this.requestToolApproval(
                        params.sessionId || 'default',
                        {
                          id: req.toolCallId,
                          name: req.name,
                          arguments: req.arguments,
                          requiresApproval: true,
                          subagentId,
                          subagentRole: roleLabel,
                        },
                      );
                    }
                    return { approved: false };
                  }
                : undefined,
          });

        const instance = new SubagentInstance({
          id: subagentId,
          parentId: params.parentId,
          sessionId: params.sessionId,
          depth,
          definition: effectiveDefinition,
          role: params.role || effectiveDefinition.role || effectiveDefinition.name,
          prompt: params.prompt,
          model: resolvedModel,
          locale: params.locale ?? this.defaultLocale,
          modelTierMap: params.modelTierMap,
          workspaceRoot: workspace,
          mainWorkspaceRoot: this.mainWorkspaceRoot || this.workspaceRoot,
          provider,
          toolRegistry: subagentToolRegistry,
          mcpManager: this.mcpManager,
          subagentManager: this,
          parentSignal: params.parentSignal,
          onFileDiff: params.onFileDiff,
          onDiagnostics: params.onDiagnostics,
          onTerminalData: params.onTerminalData,
          onCodeModified: params.onCodeModified,
          executeTerminalCommand: this.executeTerminalCommand,
          requestToolApproval: this.requestToolApproval,
          askUserQuestion: this.askUserQuestion,
          maxTokensBudget: params.maxTokensBudget ?? effectiveDefinition.maxTokensBudget,
          timeoutMs: params.timeoutMs ?? effectiveDefinition.timeoutMs,
          writablePaths: params.writablePaths,
          readonlyPaths: params.readonlyPaths,
          parentFileScopePolicy: params.parentFileScopePolicy,
          gitCheckpointService: this.gitCheckpointService,
          anthropicOAuth: params.anthropicOAuth,
          openaiOAuth: params.openaiOAuth,
          openaiAccountId: params.openaiAccountId,
          maxRateLimitRetries: this.maxRateLimitRetries,
          rateLimitBaseDelayMs: this.rateLimitBaseDelayMs,
          pluginManager: this.pluginManager,
          alias: params.alias,
          forkedFrom: params.forkedFrom || params.fork,
          initialMessages: resolvedInitialMessages,
          swarmBoardService: params.swarmBoardService,
          getSessionMessages: params.getSessionMessages,
          getAvailableModelsWithQuota:
            params.getAvailableModelsWithQuota ?? this.getAvailableModelsWithQuota,
          memoryService: this.memoryService,
          localOnlyMode: effectiveLocalOnlyMode,
          osSandboxConfig: params.osSandboxConfig
            ? normalizeOsSandboxConfig({
                ...this.osSandboxConfig,
                ...params.osSandboxConfig,
              })
            : this.osSandboxConfig,
          usingCustomProvider: Boolean(params.customProvider),
        });
        createdInstance = instance;

        this.instances.set(subagentId, instance);

        // Wire instance events to SubagentManager events
        instance.on('status', (payload) => {
          this.emit('subagent:status', {
            sessionId: params.sessionId,
            subagentId,
            status: payload.status,
            error: payload.error,
          });
        });

        instance.on('token', (payload) => {
          this.emit('subagent:token', {
            sessionId: params.sessionId,
            subagentId,
            text: payload.text,
            isThinking: payload.isThinking,
          });
        });

        instance.on('tool', (payload) => {
          this.emit('subagent:tool', {
            sessionId: params.sessionId,
            subagentId,
            toolName: payload.toolName,
            summary: payload.summary,
            status: payload.status,
          });
        });

        instance.on('quota', (payload: { model?: string; message: string }) => {
          this.emit('subagent:quota', {
            sessionId: params.sessionId,
            subagentId,
            memberName: params.alias || params.role,
            model: payload.model || instance.model,
            message: payload.message,
          });
        });

        // Emit spawned event (initially in pending status)
        this.emit('subagent:spawned', {
          sessionId: params.sessionId,
          subagent: instance.getInfo(),
        });

        return { ok: true, instance, params, subagentId };
      }),
    );

    // 2. Map created instances to parallel execution promises regulated by concurrency semaphore
    const results: Promise<SubagentExecutionResult>[] = created.map((item) => {
      if (!item.ok) {
        return Promise.resolve({
          id: `failed_${Date.now()}`,
          typeName: item.params.typeName,
          role: item.params.role,
          status: 'error' as const,
          result: `Subagent failed to complete: ${item.error.message}`,
          error: item.error.message,
          durationMs: 0,
          toolCallCount: 0,
        });
      }

      const { instance, params, subagentId } = item;
      this.instanceParams.set(subagentId, params);

      const execPromise = this.executeManagedInstance(subagentId, instance, params);

      this.executionPromises.set(subagentId, execPromise);

      if (params.background === true) {
        return Promise.resolve({
          id: subagentId,
          typeName: params.typeName,
          role: params.role,
          status: instance.getStatus(),
          result: `Subagent ${subagentId} (${params.role}) started in background. Use manage_subagents action 'wait' to await completion.`,
          durationMs: 0,
          toolCallCount: 0,
          background: true,
        });
      }

      return execPromise;
    });

    const settled = await Promise.allSettled(results);
    return settled.map((s, index) => {
      if (s.status === 'fulfilled') {
        return s.value;
      }
      const param = subagents[index];
      return {
        id: `failed_${index}`,
        typeName: param.typeName,
        role: param.role,
        status: 'error',
        result: `Subagent failed to complete: ${s.reason instanceof Error ? s.reason.message : String(s.reason)}`,
        error: s.reason instanceof Error ? s.reason.message : String(s.reason),
        durationMs: 0,
        toolCallCount: 0,
      };
    });
  }

  public async sendMessage(
    subagentId: string,
    message: string,
    sessionId?: string,
  ): Promise<string> {
    const instance = this.instances.get(subagentId);
    if (!instance || (sessionId && instance.sessionId !== sessionId)) {
      throw new Error(
        `Subagent not found with ID: ${subagentId}${sessionId ? ` in session '${sessionId}'` : ''}`,
      );
    }
    return await instance.receiveMessage(message);
  }

  public manageSubagents(
    action: 'list' | 'kill' | 'kill_all',
    subagentIds?: string[],
    sessionId?: string,
  ): SubagentInstanceInfo[] {
    if (action === 'list') {
      if (sessionId) {
        return this.getInstancesBySession(sessionId);
      }
      return this.getAllInstances();
    }

    if (action === 'kill') {
      const ids = subagentIds || [];
      const affected: SubagentInstanceInfo[] = [];
      for (const id of ids) {
        const inst = this.instances.get(id);
        if (inst && (!sessionId || inst.sessionId === sessionId)) {
          inst.abort('Terminated by manage_subagents request');
          this.cleanupKilledInstanceWorktree(inst);
          void AGY_ACP_SESSION_POOL.evictBySubagentId(id);
          HARNI_ACP_MCP_BRIDGE.unregisterBySubagentId(id);
          affected.push(inst.getInfo());
          continue;
        }
        const ext = this.externalSubagents.get(id);
        if (ext && (!sessionId || ext.sessionId === sessionId)) {
          const updated = this.upsertExternalSubagent({
            id: ext.id,
            sessionId: ext.sessionId,
            parentId: ext.parentId,
            status: 'cancelled',
            error: 'Terminated by manage_subagents request',
          });
          void AGY_ACP_SESSION_POOL.evictBySubagentId(id);
          HARNI_ACP_MCP_BRIDGE.unregisterBySubagentId(id);
          affected.push(updated);
        }
      }
      return affected;
    }

    if (action === 'kill_all') {
      const affected: SubagentInstanceInfo[] = [];
      for (const inst of this.instances.values()) {
        if (!sessionId || inst.sessionId === sessionId) {
          inst.abort('Terminated by kill_all request');
          this.cleanupKilledInstanceWorktree(inst);
          void AGY_ACP_SESSION_POOL.evictBySubagentId(inst.id);
          HARNI_ACP_MCP_BRIDGE.unregisterBySubagentId(inst.id);
          affected.push(inst.getInfo());
        }
      }
      for (const ext of this.externalSubagents.values()) {
        if (!sessionId || ext.sessionId === sessionId) {
          if (ext.status !== 'completed' && ext.status !== 'error' && ext.status !== 'cancelled') {
            const updated = this.upsertExternalSubagent({
              id: ext.id,
              sessionId: ext.sessionId,
              parentId: ext.parentId,
              status: 'cancelled',
              error: 'Terminated by kill_all request',
            });
            affected.push(updated);
          }
          void AGY_ACP_SESSION_POOL.evictBySubagentId(ext.id);
          HARNI_ACP_MCP_BRIDGE.unregisterBySubagentId(ext.id);
        }
      }
      return affected;
    }

    return [];
  }

  public killSubagent(subagentId: string, sessionId?: string): boolean {
    const affected = this.manageSubagents('kill', [subagentId], sessionId);
    return affected.length > 0;
  }

  public async switchSubagentModel(
    subagentId: string,
    newModel: string,
    sessionId?: string,
  ): Promise<{
    success: boolean;
    subagentId: string;
    model: string;
    resumed: boolean;
    message: string;
  }> {
    const instance = this.instances.get(subagentId);
    if (!instance || (sessionId && instance.sessionId !== sessionId)) {
      return {
        success: false,
        subagentId,
        model: newModel,
        resumed: false,
        message: `Subagent '${subagentId}' not found${sessionId ? ` in session '${sessionId}'` : ''}.`,
      };
    }
    if (instance.getStatus() === 'cancelled') {
      return {
        success: false,
        subagentId,
        model: newModel,
        resumed: false,
        message: `Cannot switch model of cancelled subagent '${subagentId}'.`,
      };
    }

    instance.setModel(newModel);
    const storedParams = this.instanceParams.get(subagentId);
    if (storedParams) {
      storedParams.model = newModel;
    }

    const status = instance.getStatus();
    let resumed = false;
    if (
      !instance.isRunning() &&
      !this.resumingIds.has(subagentId) &&
      (status === 'idle' || status === 'completed' || status === 'error')
    ) {
      instance.enqueueMessage(
        `[SYSTEM] Your model has been switched to '${newModel}'. Resume any unfinished work.`,
        false,
      );
      resumed = true;
      void this.resumeSubagent(subagentId);
    }

    return {
      success: true,
      subagentId,
      model: newModel,
      resumed,
      message: `Switched subagent '${subagentId}' model to '${newModel}'${resumed ? ' and resumed execution' : ''}.`,
    };
  }

  public async mergeSubagentWorktree(
    subagentId: string,
    commitMessage?: string,
    sessionId?: string,
  ): Promise<{ success: boolean; message: string }> {
    const instance = this.instances.get(subagentId);
    if (!instance || (sessionId && instance.sessionId !== sessionId)) {
      return {
        success: false,
        message: `Subagent '${subagentId}' not found${sessionId ? ` in session '${sessionId}'` : ''}.`,
      };
    }
    if (!this.gitCheckpointService) {
      return { success: false, message: 'GitCheckpointService is not configured.' };
    }
    const info = instance.getInfo();
    if (!info.worktreePath) {
      return { success: false, message: `Subagent '${subagentId}' has no active worktree.` };
    }

    const baseWorkspace = this.instanceParams.get(subagentId)?.workspaceRoot || this.workspaceRoot;
    const scopePolicy = instance.getFileScopePolicy();
    if (hasActiveFileScope(scopePolicy)) {
      await auditAndRevertOutOfScopeChanges({
        workspaceRoot: info.worktreePath,
        policy: scopePolicy,
        gitCheckpointService: this.gitCheckpointService,
        baselineChangedFiles: instance.getBaselineChangedFiles(),
      });
    }
    const msg =
      commitMessage || `subagent(${info.alias || info.role}): merge worktree ${subagentId}`;
    const res = await this.gitCheckpointService.mergeWorktree(baseWorkspace, subagentId, msg);
    if (res.success) {
      instance.clearWorktreeInfo();
      instance.setWorkspaceRoot(baseWorkspace);
    }
    return res;
  }

  public async discardSubagentWorktree(
    subagentId: string,
    sessionId?: string,
  ): Promise<{ success: boolean; message: string }> {
    const instance = this.instances.get(subagentId);
    if (!instance || (sessionId && instance.sessionId !== sessionId)) {
      return {
        success: false,
        message: `Subagent '${subagentId}' not found${sessionId ? ` in session '${sessionId}'` : ''}.`,
      };
    }
    if (!this.gitCheckpointService) {
      return { success: false, message: 'GitCheckpointService is not configured.' };
    }

    const baseWorkspace = this.instanceParams.get(subagentId)?.workspaceRoot || this.workspaceRoot;
    const res = await this.gitCheckpointService.discardWorktree(baseWorkspace, subagentId);
    if (res.success) {
      instance.clearWorktreeInfo();
      instance.setWorkspaceRoot(baseWorkspace);
    }
    return res;
  }

  public async waitForSubagent(subagentId: string): Promise<SubagentInstanceInfo | null> {
    const list = await this.waitForSubagents([subagentId]);
    return list[0] || null;
  }

  public async waitForSubagents(
    subagentIds?: string[],
    sessionId?: string,
  ): Promise<SubagentInstanceInfo[]> {
    let targetInstances: SubagentInstance[] = [];

    if (subagentIds && subagentIds.length > 0) {
      for (const id of subagentIds) {
        const inst = this.instances.get(id);
        if (inst && (!sessionId || inst.sessionId === sessionId)) {
          targetInstances.push(inst);
        }
      }
    } else {
      for (const inst of this.instances.values()) {
        if (!sessionId || inst.sessionId === sessionId) {
          const status = inst.getStatus();
          if (
            status === 'pending' ||
            status === 'running' ||
            status === 'waiting_for_input'
          ) {
            targetInstances.push(inst);
          }
        }
      }
    }

    await Promise.allSettled(
      targetInstances.map(async (inst) => {
        const execPromise = this.executionPromises.get(inst.id);
        if (execPromise) {
          try {
            await execPromise;
          } catch {
            // ignore error since instance.getInfo() captures state
          }
        } else {
          await inst.waitForCompletion();
        }
      }),
    );

    return targetInstances.map((inst) => inst.getInfo());
  }

  public clearSessionSubagents(sessionId?: string): void {
    for (const [id, inst] of this.instances.entries()) {
      if (!sessionId || inst.sessionId === sessionId) {
        inst.abort('Session cleared');
        this.cleanupKilledInstanceWorktree(inst);
        void AGY_ACP_SESSION_POOL.evictBySubagentId(id);
        HARNI_ACP_MCP_BRIDGE.unregisterBySubagentId(id);
        this.instances.delete(id);
        this.instanceParams.delete(id);
        this.executionPromises.delete(id);
        this.resumingIds.delete(id);
      }
    }
    for (const [id, ext] of this.externalSubagents.entries()) {
      if (!sessionId || ext.sessionId === sessionId) {
        void AGY_ACP_SESSION_POOL.evictBySubagentId(id);
        HARNI_ACP_MCP_BRIDGE.unregisterBySubagentId(id);
        this.externalSubagents.delete(id);
      }
    }
  }

  private cleanupKilledInstanceWorktree(inst: SubagentInstance): void {
    const info = inst.getInfo();
    if (!info.worktreePath) {
      return;
    }
    const storedParams = this.instanceParams.get(inst.id);
    const baseWorkspace = storedParams?.workspaceRoot || this.workspaceRoot;
    inst.clearWorktreeInfo();
    inst.setWorkspaceRoot(baseWorkspace);
    storedParams?.swarmBoardService?.updateMemberWorktree(
      inst.sessionId,
      inst.id,
      undefined,
      undefined,
    );
    if (this.gitCheckpointService) {
      void this.gitCheckpointService.discardWorktree(baseWorkspace, inst.id).catch(() => {});
    }
  }

  public abortSessionSubagents(sessionId: string): void {
    for (const inst of this.instances.values()) {
      if (inst.sessionId === sessionId) {
        inst.abort('Session aborted');
      }
    }
    for (const ext of this.externalSubagents.values()) {
      if (
        ext.sessionId === sessionId &&
        ext.status !== 'completed' &&
        ext.status !== 'error' &&
        ext.status !== 'cancelled'
      ) {
        this.upsertExternalSubagent({
          id: ext.id,
          sessionId: ext.sessionId,
          parentId: ext.parentId,
          status: 'cancelled',
          error: 'Session aborted',
        });
      }
    }
  }

  private async executeManagedInstance(
    subagentId: string,
    instance: SubagentInstance,
    params: SpawnSubagentParams,
  ): Promise<SubagentExecutionResult> {
    if (instance.getStatus() === 'cancelled' || params.parentSignal?.aborted) {
      if (instance.getStatus() !== 'cancelled') {
        instance.abort('Parent task cancelled');
      }
      const cancelReason =
        params.parentSignal?.aborted
          ? 'Parent task cancelled'
          : instance.getInfo().error || 'Subagent execution cancelled';
      const cancelledResult: SubagentExecutionResult = {
        id: subagentId,
        typeName: params.typeName,
        role: params.role,
        status: 'cancelled',
        result: cancelReason,
        error: cancelReason,
        durationMs: 0,
        toolCallCount: 0,
        background: params.background,
      };
      this.emit('subagent:completed', {
        sessionId: params.sessionId,
        subagentId,
        status: 'cancelled',
        result: cancelledResult.result,
        error: cancelledResult.error,
        durationMs: 0,
        background: params.background,
        role: params.role,
      });
      return cancelledResult;
    }

    const queueAbort = new AbortController();
    const onParentAbort = () => queueAbort.abort();
    params.parentSignal?.addEventListener('abort', onParentAbort, { once: true });
    const onInstanceStatus = (p: { status: import('@harni/types').SubagentStatus }) => {
      if (p.status === 'cancelled') {
        queueAbort.abort();
      }
    };
    instance.on('status', onInstanceStatus);

    let slotAcquired = false;
    try {
      slotAcquired = await this.acquireConcurrencySlot(queueAbort.signal);
    } finally {
      params.parentSignal?.removeEventListener('abort', onParentAbort);
      instance.off('status', onInstanceStatus);
    }

    if (!slotAcquired || instance.getStatus() === 'cancelled' || params.parentSignal?.aborted) {
      this.resumingIds.delete(subagentId);
      if (slotAcquired) {
        this.releaseConcurrencySlot();
      }
      if (instance.getStatus() !== 'cancelled') {
        instance.abort(
          params.parentSignal?.aborted ? 'Parent task cancelled' : 'Subagent execution cancelled',
        );
      }
      const cancelReason =
        params.parentSignal?.aborted
          ? 'Parent task cancelled'
          : instance.getInfo().error || 'Subagent execution cancelled';
      const cancelledResult: SubagentExecutionResult = {
        id: subagentId,
        typeName: params.typeName,
        role: params.role,
        status: 'cancelled',
        result: cancelReason,
        error: cancelReason,
        durationMs: 0,
        toolCallCount: 0,
        background: params.background,
      };
      this.emit('subagent:completed', {
        sessionId: params.sessionId,
        subagentId,
        status: 'cancelled',
        result: cancelledResult.result,
        error: cancelledResult.error,
        durationMs: 0,
        background: params.background,
        role: params.role,
      });
      return cancelledResult;
    }

    const baseWorkspace = params.workspaceRoot || this.workspaceRoot;
    let createdWorktree: { worktreePath: string; branch: string } | null = null;
    const existingInfo = instance.getInfo();
    const isWorktreeIsolation =
      params.isolation === 'worktree' ||
      params.isolation === 'share' ||
      params.isolation === 'branch';

    if (
      isWorktreeIsolation &&
      this.gitCheckpointService &&
      (await this.gitCheckpointService.isGitRepo(baseWorkspace))
    ) {
      if (
        existingInfo.worktreePath &&
        existingInfo.worktreeBranch &&
        fs.existsSync(existingInfo.worktreePath)
      ) {
        createdWorktree = {
          worktreePath: existingInfo.worktreePath,
          branch: existingInfo.worktreeBranch,
        };
        instance.setWorkspaceRoot(existingInfo.worktreePath);
        params.swarmBoardService?.updateMemberWorktree(
          params.sessionId,
          subagentId,
          existingInfo.worktreePath,
          existingInfo.worktreeBranch,
        );
      } else {
        try {
          const wtMode =
            params.isolation === 'share'
              ? 'share'
              : params.isolation === 'branch'
                ? 'branch'
                : 'worktree';
          const wt = await this.gitCheckpointService.createWorktree(
            baseWorkspace,
            subagentId,
            undefined,
            { mode: wtMode },
          );
          createdWorktree = wt;
          instance.setWorkspaceRoot(wt.worktreePath);
          instance.setWorktreeInfo(wt.worktreePath, wt.branch);
          params.swarmBoardService?.updateMemberWorktree(
            params.sessionId,
            subagentId,
            wt.worktreePath,
            wt.branch,
          );
        } catch (wtErr) {
          console.warn(`[SubagentManager] Failed to create worktree for ${subagentId}:`, wtErr);
          instance.clearWorktreeInfo();
          instance.setWorkspaceRoot(baseWorkspace);
        }
      }
    }

    let result: SubagentExecutionResult | undefined;
    try {
      result = await instance.run();

      if (createdWorktree) {
        result.worktreePath = createdWorktree.worktreePath;
        result.worktreeBranch = createdWorktree.branch;

        if (result.status === 'completed' && params.autoMergeWorktree !== false) {
          const mergeRes = await this.gitCheckpointService!.mergeWorktree(
            baseWorkspace,
            subagentId,
            `subagent(${params.role}): completed task ${subagentId}`,
          );
          result.worktreeMerged = mergeRes.success;
          if (mergeRes.success) {
            instance.clearWorktreeInfo();
            instance.setWorkspaceRoot(baseWorkspace);
            params.swarmBoardService?.updateMemberWorktree(
              params.sessionId,
              subagentId,
              undefined,
              undefined,
            );
          }
        } else if (result.status === 'cancelled') {
          await this.gitCheckpointService!.discardWorktree(baseWorkspace, subagentId);
          instance.clearWorktreeInfo();
          instance.setWorkspaceRoot(baseWorkspace);
          params.swarmBoardService?.updateMemberWorktree(
            params.sessionId,
            subagentId,
            undefined,
            undefined,
          );
        }
      }

      this.emit('subagent:completed', {
        sessionId: params.sessionId,
        subagentId,
        status: result.status,
        result: result.result,
        error: result.error,
        durationMs: result.durationMs,
        tokenUsage: result.tokenUsage,
        codeModified: result.codeModified,
        structuredReport: result.structuredReport,
        worktreePath: result.worktreePath,
        worktreeBranch: result.worktreeBranch,
        background: params.background,
        role: params.role,
      });
    } finally {
      this.resumingIds.delete(subagentId);
      this.releaseConcurrencySlot();
      const willResume =
        result?.status === 'completed' &&
        instance.hasPendingInbox() &&
        !instance.isTokenBudgetExhausted();
      if (!willResume) {
        if (params.customProvider instanceof AntigravityProvider) {
          void params.customProvider.releaseSession().catch(() => {});
        }
        void AGY_ACP_SESSION_POOL.evictBySubagentId(subagentId);
        HARNI_ACP_MCP_BRIDGE.unregisterBySubagentId(subagentId);
      }
    }

    if (
      result &&
      result.status === 'completed' &&
      instance.hasPendingInbox() &&
      !instance.isTokenBudgetExhausted()
    ) {
      queueMicrotask(() => {
        void this.resumeSubagent(subagentId);
      });
    }

    return result!;
  }

  private createScopedToolRegistry(
    definition: SubagentDefinition,
    swarmEnabled?: boolean,
  ): ToolRegistry {
    const scopedRegistry = new ToolRegistry(false);

    const allowed = definition.allowedTools
      ? new Set(definition.allowedTools.map((t: string) => t.toLowerCase()))
      : null;

    // Ask question
    if (!allowed || allowed.has('ask_question')) {
      scopedRegistry.register(new AskQuestionTool());
    }

    // Read tools
    if (!allowed || allowed.has('read_file')) {
      scopedRegistry.register(new ReadFileTool());
    }
    if (!allowed || allowed.has('list_files')) {
      scopedRegistry.register(new ListFilesTool());
    }
    if (!allowed || allowed.has('search_files')) {
      scopedRegistry.register(new SearchFilesTool());
    }

    // Write tools
    const allowWrite =
      definition.enableWriteTools ??
      (allowed ? (allowed.has('write_file') || allowed.has('write_to_file')) : true);
    if (allowWrite) {
      if (!allowed || allowed.has('write_file') || allowed.has('write_to_file')) {
        scopedRegistry.register(new WriteFileTool());
      }
      if (!allowed || allowed.has('edit_file') || allowed.has('replace_file_content')) {
        scopedRegistry.register(new ReplaceFileContentTool());
      }
    }

    // Command execution
    if (!allowed || allowed.has('run_command') || allowed.has('execute_command')) {
      scopedRegistry.register(new ExecuteCommandTool());
    }

    // Subagent orchestration tools
    if (definition.enableSubagentTools) {
      scopedRegistry.register(new InvokeSubagentTool());
      scopedRegistry.register(new SendMessageTool());
      scopedRegistry.register(new ManageSubagentsTool());
      scopedRegistry.register(new DefineSubagentTool());
      scopedRegistry.register(new SwarmTool());
      scopedRegistry.register(new SwarmWaitTool());
    } else if (swarmEnabled) {
      scopedRegistry.register(new SwarmTool());
      scopedRegistry.register(new SwarmWaitTool());
    }

    // Skills integration
    if (this.skillRegistry && (!allowed || allowed.has('use_skill'))) {
      scopedRegistry.register(new UseSkillTool(this.skillRegistry));
    }

    // Memory tools
    if (!allowed || allowed.has('memory_search')) {
      scopedRegistry.register(new MemorySearchTool());
    }
    if ((!allowed && definition.enableSubagentTools) || allowed?.has('memory_save')) {
      scopedRegistry.register(new MemorySaveTool());
    }
    if ((!allowed && definition.enableSubagentTools) || allowed?.has('memory_forget')) {
      scopedRegistry.register(new MemoryForgetTool());
    }

    return scopedRegistry;
  }
}
