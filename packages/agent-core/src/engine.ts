import { EventEmitter } from 'node:events';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import * as os from 'node:os';
import { ContextManager } from './context/contextManager.js';
import { SystemPromptBuilder } from './prompts/systemPrompt.js';
import { BaseLLMProvider } from './providers/baseProvider.js';
import { AntigravityProvider } from './providers/antigravityProvider.js';
import { AGY_ACP_SESSION_POOL } from './providers/agyAcpSession.js';
import { HARNI_ACP_MCP_BRIDGE } from './providers/harniAcpMcpBridge.js';
import { ProviderFactory } from './providers/providerFactory.js';
import { isMutatingNativeTool, normalizeToolArguments, normalizeToolCall } from './tools/toolAdapter.js';
import { ToolRegistry } from './tools/toolRegistry.js';
import { SkillRegistry } from './skills/skillRegistry.js';
import { McpServerManager } from './mcp/mcpServerManager.js';
import { SubagentManager } from './subagents/subagentManager.js';
import { SubagentRegistry } from './subagents/subagentRegistry.js';
import { SchedulerService } from './scheduler/schedulerService.js';
import { extractChannelMentions, SwarmBoardService } from './swarm/swarmBoardService.js';
import { SwarmStallMonitor } from './swarm/swarmStallMonitor.js';
import { AutoTestRunner } from './testing/autoTestRunner.js';
import {
  VerificationRunner,
  type RunVerificationOptions,
} from './testing/verificationRunner.js';
import { GitCheckpointService } from './git/gitCheckpointService.js';
import { ExperienceManager } from './harness/experienceManager.js';
import { ContrastiveProbeRunner } from './harness/contrastiveProbeRunner.js';
import { MemoryService } from './memory/memoryService.js';
import { MemoryReflector, type ReflectionLlmCaller } from './memory/memoryReflector.js';
import { MemoryCompactionFlusher } from './memory/memoryCompactionFlusher.js';
import { MemoryStalenessChecker } from './memory/memoryStaleness.js';
import { MemoryPromoter } from './memory/memoryPromoter.js';
import {
  createDefaultDecisionModelConfig,
  DecisionService,
} from './decision/decisionService.js';
import { UsageTrackingService } from './usage/usageTrackingService.js';
import {
  auditAndRevertOutOfScopeChanges,
  captureBaselineChangedFiles,
  formatFileScopePromptSection,
  formatScopeViolationWarning,
  hasActiveFileScope,
  isFileScopeCheckedTool,
  isPathWritable,
  mergeFileScopePolicies,
} from './utils/fileScopeGuard.js';
import {
  assertLocalOnlyAllowed,
  isLocalProviderConfig,
  LocalOnlyModeError,
} from './utils/localOnlyGuard.js';
import {
  detectOsSandboxCapabilities,
  formatOsSandboxPromptNote,
} from './sandbox/osSandbox.js';
import { redactSecrets } from './utils/secretGuard.js';
import type { SecretGuard } from './utils/secretGuard.js';
import type { UnattendedToolGuard } from './automation/automationPermissionGuard.js';
import { inspectWorkspaceHooks } from './hooks/hookConfigLoader.js';
import {
  createEmptyDecisionLayerUsage,
  getDecisionProviderPreset,
  isDecisionProviderType,
  normalizeAgentMode,
  normalizeOsSandboxConfig,
  normalizeUserHooksConfig,
  estimateTokenCostUsd,
  roundUsd,
} from '@harni/types';
import type { ToolExecutionContext } from './tools/baseTool.js';
import type {
  AgentMode,
  AgentStatus,
  AntigravityExecutionMode,
  AppLocale,
  AutoTestConfig,
  ChatMessage,
  FileAttachment,
  CheckpointInfo,
  ContrastiveProbeParams,
  ContrastiveProbeResult,
  CreatePullRequestParams,
  CreatePullRequestResult,
  DecisionAuthMode,
  DecisionCallEventInput,
  DecisionLayerUsage,
  DecisionModelConfig,
  DecisionModelPublicConfig,
  DecisionProviderType,
  DecisionStatsPersistenceAdapter,
  DecisionStatsSnapshot,
  DecisionTestResult,
  EpisodicRecallItem,
  FileDiff,
  FileScopePolicy,
  GitBranchesResponse,
  GitBranchSwitchResult,
  GitFileRevertResult,
  GitWorkingTreeChangesResponse,
  HarnessExperience,
  HookTestRequest,
  HookTestResponse,
  LLMProviderType,
  MemoryEmbeddingConfig,
  MemoryEmbeddingPublicConfig,
  MemoryItem,
  MemoryLearningMode,
  MemoryPromoteResult,
  MemoryPromoteTarget,
  MemoryReflectionModelConfig,
  MemoryStalenessReport,
  ModelQuotaResponse,
  NormalizedOsSandboxConfig,
  NormalizedUserHooksConfig,
  OsSandboxCapabilities,
  OsSandboxConfig,
  OsSandboxStatusResponse,
  ServerToClientEvents,
  SessionUsagePersistenceAdapter,
  SubagentModelTier,
  SubagentStatus,
  SwarmBoardState,
  SwarmMessage,
  SwarmPersistenceAdapter,
  SwarmPlanOverview,
  SystemPromptSection,
  TaskState,
  TaskUsageBreakdown,
  TokenUsage,
  ToolCall,
  ToolCallRequest,
  ToolResult,
  UsageLayerSummary,
  UserHooksConfig,
  UserHooksStatusResponse,
  VerificationReport,
  VerificationStageName,
  WorktreeMergeResult,
  WorktreeStatusInfo,
  WorktreeTargetInfo,
  WorkflowPlugin,
  WorkflowPluginContext,
  ToolCallMiddlewareContext,
} from '@harni/types';
import {
  WorkflowPluginManager,
  createDefaultWorkflowPlugins,
  ExperienceLearningPlugin,
  AutoTestRepairPlugin,
  UserHooksPlugin,
} from './plugins/index.js';
import type { McpOAuthTokenProvider, McpServerConfig } from './mcp/mcpTypes.js';
import type { McpManagerConnectResult } from './mcp/mcpServerManager.js';

export interface AgentEngineConfig {
  workspaceRoot: string;
  defaultProvider?: LLMProviderType;
  defaultModel?: string;
  locale?: AppLocale;
  apiKey?: string;
  baseURL?: string;
  customInstructions?: string;
  executeTerminalCommand?: (
    command: string,
    cwd?: string,
    onData?: (data: string) => void,
  ) => Promise<{ exitCode: number; output: string }>;
  mcpEnabled?: boolean;
  mcpServers?: Record<string, McpServerConfig>;
  mcpOAuthTokenProvider?: McpOAuthTokenProvider;
  subagentsEnabled?: boolean;
  strictOrchestration?: boolean;
  maxSubagentDepth?: number;
  maxSubagentConcurrent?: number;
  modelTierMap?: Partial<Record<SubagentModelTier, string>>;
  autoTestEnabled?: boolean;
  testCommand?: string;
  maxTestRetries?: number;
  gitCheckpointEnabled?: boolean;
  worktreeIsolationEnabled?: boolean;
  worktreeTimeoutMs?: number;
  experienceLearningEnabled?: boolean;
  experienceStorageDir?: string;
  dynamicHarnessEnabled?: boolean;
  /** @deprecated Antigravity now runs exclusively in ACP mode; ignored. */
  antigravityMode?: AntigravityExecutionMode;
  pluginManager?: WorkflowPluginManager;
  memoryService?: MemoryService;
  memoryDbPath?: string;
  memoryLearningMode?: MemoryLearningMode;
  reflectionLlmCaller?: ReflectionLlmCaller;
  localOnlyMode?: boolean;
  osSandboxConfig?: Partial<OsSandboxConfig>;
  userHooksConfig?: Partial<UserHooksConfig>;
  swarmPersistenceAdapter?: SwarmPersistenceAdapter;
  swarmStallIdleTimeoutMs?: number;
}

interface WakeupEvent {
  id: string;
  source: 'subagent' | 'schedule' | 'message';
  sourceId?: string;
  summary: string;
  payloadText: string;
  timestamp: number;
}

interface SessionTask {
  sessionId: string;
  taskState: TaskState;
  contextManager: ContextManager;
  abortController: AbortController | null;
  runId: number;
  activeLoopPromise?: Promise<void> | null;
  pendingApproval: {
    toolCallId: string;
    resolve: (approved: boolean, feedback?: string) => void;
  } | null;
  pendingQuestion?: {
    toolCallId: string;
    resolve: (answer: { answers: string[]; customInput?: string }) => void;
  } | null;
  workspaceRoot: string;
  mainWorkspaceRoot?: string;
  codeModified: boolean;
  hasModifiedCodeInTask: boolean;
  autoTestRetries: number;
  autoTestConfig: AutoTestConfig;
  checkpointId?: string;
  isWorktree?: boolean;
  worktreeBranch?: string;
  subagentsEnabled: boolean;
  strictOrchestration: boolean;
  locale?: AppLocale;
  modelTierMap?: Partial<Record<SubagentModelTier, string>>;
  anthropicOAuth?: boolean;
  openaiOAuth?: boolean;
  openaiAccountId?: string;
  subagentTokenUsage: TokenUsage;
  mainReportedUsage?: TokenUsage;
  mainUsageReported?: boolean;
  mainTurnsCompleted?: number;
  mainEstimatedCostUsd?: number;
  mainPricingSource?: import('@harni/types').CostPricingSource;
  subagentEstimatedCostUsd?: number;
  subagentPricingSource?: import('@harni/types').CostPricingSource;
  decisionUsage?: DecisionLayerUsage;
  lastProviderBaseUrl?: string;
  cachedExperiences?: HarnessExperience[];
  successfulActions: string[];
  encounteredErrors: string[];
  modifiedFiles: Set<string>;
  testFailureDiffs: string[];
  experienceSaved?: boolean;
  pendingExperiencePromise?: Promise<void>;
  pluginStates: Map<string, unknown>;
  wakeupQueue: WakeupEvent[];
  isLoopRunning: boolean;
  lastProvider?: BaseLLMProvider;
  usingCustomProvider?: boolean;
  fileScopePolicy?: FileScopePolicy;
  baselineChangedFiles?: Set<string>;
  osSandboxConfig?: NormalizedOsSandboxConfig;
  verbatimPrompt?: boolean;
  secretGuard?: SecretGuard;
  unattendedGuard?: UnattendedToolGuard;
  budgetLimit?: { maxTokensPerRun?: number; maxCostUsdPerRun?: number };
  maxRuntimeMs?: number;
  budgetExceeded?: boolean;
  budgetExceededReason?: string;
  timedOut?: boolean;
}

export class AgentCoreEngine extends EventEmitter {
  private workspaceRoot: string;
  private defaultProvider: LLMProviderType;
  private defaultModel?: string;
  private defaultLocale?: AppLocale;
  private apiKey?: string;
  private baseURL?: string;
  private customInstructions?: string;
  private executeTerminalCommand?: (
    command: string,
    cwd?: string,
    onData?: (data: string) => void,
  ) => Promise<{ exitCode: number; output: string }>;

  private toolRegistry: ToolRegistry;
  private skillRegistry: SkillRegistry;
  private mcpManager: McpServerManager;
  private subagentManager: SubagentManager;
  private schedulerService: SchedulerService;
  private swarmBoardService: SwarmBoardService;
  private stallMonitor: SwarmStallMonitor;
  private quotaProvider?: () => Promise<ModelQuotaResponse | null>;
  private gitCheckpointService: GitCheckpointService;
  private mcpEnabled: boolean = false;
  private mcpServers?: Record<string, McpServerConfig>;
  private pluginManager: WorkflowPluginManager;
  private memoryService?: MemoryService;
  private _memoryLearningMode: MemoryLearningMode = 'auto';
  private _memoryReflectionConfig: MemoryReflectionModelConfig = {};
  private _reflectionBaseUrl?: string;
  private rawMemoryEmbeddingConfig?: MemoryEmbeddingConfig;
  private decisionService = new DecisionService();
  private usageTrackingService = new UsageTrackingService();
  private rawDecisionModelConfig: DecisionModelConfig = createDefaultDecisionModelConfig();
  private decisionKeyMeta = {
    hasOwnApiKey: false,
    hasSharedGeminiKey: false,
    hasSharedProviderKey: false,
  };
  private reflectionLlmCaller?: ReflectionLlmCaller;
  private memoryReflector?: MemoryReflector;
  private compactionFlusher?: MemoryCompactionFlusher;
  private localOnlyMode: boolean = false;
  private protectedLocalhostPorts: number[] = [];
  private osSandboxConfig: NormalizedOsSandboxConfig = normalizeOsSandboxConfig();
  private userHooksConfig: NormalizedUserHooksConfig = normalizeUserHooksConfig();

  public autoApprove: boolean = false;

  private _autoTestEnabled: boolean = true;
  public get autoTestEnabled(): boolean {
    return (
      this._autoTestEnabled &&
      (this.pluginManager?.isPluginEnabled('harni.auto-test-repair') ?? true)
    );
  }
  public set autoTestEnabled(enabled: boolean) {
    this._autoTestEnabled = enabled;
    this.pluginManager?.setPluginEnabled('harni.auto-test-repair', enabled);
  }

  private _gitCheckpointEnabled: boolean = true;
  public get gitCheckpointEnabled(): boolean {
    return this._gitCheckpointEnabled;
  }
  public set gitCheckpointEnabled(enabled: boolean) {
    this._gitCheckpointEnabled = enabled;
    if (!enabled && !this._worktreeIsolationEnabled) {
      this.pluginManager?.setPluginEnabled('harni.git-workspace', false);
    } else if (enabled) {
      this.pluginManager?.setPluginEnabled('harni.git-workspace', true);
    }
  }

  private _worktreeIsolationEnabled: boolean = false;
  public get worktreeIsolationEnabled(): boolean {
    return this._worktreeIsolationEnabled;
  }
  public set worktreeIsolationEnabled(enabled: boolean) {
    this._worktreeIsolationEnabled = enabled;
    if (!enabled && !this._gitCheckpointEnabled) {
      this.pluginManager?.setPluginEnabled('harni.git-workspace', false);
    } else if (enabled) {
      this.pluginManager?.setPluginEnabled('harni.git-workspace', true);
    }
  }

  public worktreeTimeoutMs: number = 180000;
  public subagentsEnabled: boolean = true;
  public strictOrchestration: boolean = false;
  private _dynamicHarnessEnabled: boolean = true;
  public get dynamicHarnessEnabled(): boolean {
    return this._dynamicHarnessEnabled;
  }
  public set dynamicHarnessEnabled(enabled: boolean) {
    this._dynamicHarnessEnabled = enabled;
    this.subagentManager?.setDynamicHarnessEnabled(enabled);
  }

  private _experienceLearningEnabled: boolean = false;
  public get experienceLearningEnabled(): boolean {
    return this._experienceLearningEnabled;
  }
  public set experienceLearningEnabled(enabled: boolean) {
    this._experienceLearningEnabled = enabled;
    this.pluginManager?.setPluginEnabled('harni.experience-learning', enabled);
    if (enabled && !this.experienceManager) {
      this.experienceManager = this.getExperienceManagerForRoot(this.workspaceRoot);
    }
  }
  private experienceStorageDir?: string;
  public experienceManager?: ExperienceManager;
  private experienceManagersByRoot = new Map<string, ExperienceManager>();
  private defaultTestCommand?: string;
  private maxTestRetries: number = 5;

  private tasksBySession = new Map<string, SessionTask>();
  private latestVerificationReports = new Map<string, VerificationReport>();
  private subagentApprovalQueues = new Map<string, Promise<void>>();
  private subagentQuestionQueues = new Map<string, Promise<void>>();
  private lastActiveSessionId: string = 'default';

  public getPluginManager(): WorkflowPluginManager {
    return this.pluginManager;
  }

  public registerPlugin(plugin: WorkflowPlugin): void {
    this.pluginManager.register(plugin);
  }

  public unregisterPlugin(pluginId: string): boolean {
    return this.pluginManager.unregister(pluginId);
  }

  public setPluginEnabled(pluginId: string, enabled: boolean): void {
    this.pluginManager.setPluginEnabled(pluginId, enabled);
    if (pluginId === 'harni.experience-learning') {
      this._experienceLearningEnabled = enabled;
      if (enabled && !this.experienceManager) {
        this.experienceManager = this.getExperienceManagerForRoot(this.workspaceRoot);
      }
    } else if (pluginId === 'harni.auto-test-repair') {
      this._autoTestEnabled = enabled;
    }
  }

  constructor(config: AgentEngineConfig) {
    super();
    this.workspaceRoot = config.workspaceRoot;
    this.defaultProvider = config.defaultProvider ?? 'anthropic';
    this.defaultModel = config.defaultModel;
    this.defaultLocale = config.locale;
    this.apiKey = config.apiKey;
    this.baseURL = config.baseURL;
    this.customInstructions = config.customInstructions;
    this.executeTerminalCommand = config.executeTerminalCommand;
    this.mcpEnabled = config.mcpEnabled ?? false;
    this.mcpServers = config.mcpServers;
    this._autoTestEnabled = config.autoTestEnabled ?? true;
    this.defaultTestCommand = config.testCommand;
    this.maxTestRetries = config.maxTestRetries ?? 5;
    this._gitCheckpointEnabled = config.gitCheckpointEnabled ?? true;
    this._worktreeIsolationEnabled = config.worktreeIsolationEnabled ?? false;
    this.worktreeTimeoutMs = config.worktreeTimeoutMs ?? 180000;
    this.subagentsEnabled = config.subagentsEnabled ?? true;
    this.strictOrchestration = config.strictOrchestration ?? false;
    this.dynamicHarnessEnabled = config.dynamicHarnessEnabled ?? true;
    this._experienceLearningEnabled = config.experienceLearningEnabled ?? false;
    this.experienceStorageDir = config.experienceStorageDir;
    this._memoryLearningMode = config.memoryLearningMode ?? 'auto';
    this.reflectionLlmCaller = config.reflectionLlmCaller;
    this.localOnlyMode = Boolean(config.localOnlyMode);
    this.decisionService.setLocalOnlyMode(this.localOnlyMode);
    const envSandboxBinary = process.env.HARNI_SANDBOX_BINARY?.trim();
    this.osSandboxConfig = normalizeOsSandboxConfig({
      ...(config.osSandboxConfig ?? {}),
      ...(config.osSandboxConfig?.binaryPath || !envSandboxBinary
        ? {}
        : { binaryPath: envSandboxBinary }),
    });
    if (config.userHooksConfig) {
      this.userHooksConfig = normalizeUserHooksConfig(config.userHooksConfig);
    }

    if (config.memoryService) {
      this.memoryService = config.memoryService;
    } else if (config.memoryDbPath) {
      this.memoryService = new MemoryService({ dbPath: config.memoryDbPath });
    }

    if (this.memoryService) {
      this.memoryService.setDecisionService(this.decisionService);
      this.memoryService.setLocalOnlyModeGetter(() => this.localOnlyMode);
      this.memoryReflector = new MemoryReflector(this.memoryService);
      this.compactionFlusher = new MemoryCompactionFlusher(
        this.memoryService,
        this.memoryReflector,
      );
    }

    this.gitCheckpointService = new GitCheckpointService();
    this.skillRegistry = new SkillRegistry(true);
    this.toolRegistry = new ToolRegistry(true, this.skillRegistry);
    this.mcpManager = new McpServerManager({
      workspaceRoot: config.workspaceRoot,
      oauthTokenProvider: config.mcpOAuthTokenProvider,
      localOnlyMode: this.localOnlyMode,
      onAppsChanged: (apps) => {
        this.emitEvent('mcp:apps:updated', { apps });
      },
    });
    this.schedulerService = new SchedulerService();
    this.swarmBoardService = new SwarmBoardService();
    if (config.swarmPersistenceAdapter) {
      this.swarmBoardService.setPersistenceAdapter(config.swarmPersistenceAdapter);
    }

    this.pluginManager = config.pluginManager ?? new WorkflowPluginManager();

    this.subagentManager = new SubagentManager({
      workspaceRoot: config.workspaceRoot,
      mainWorkspaceRoot: config.workspaceRoot,
      defaultProvider: this.defaultProvider,
      defaultModel: this.defaultModel,
      locale: this.defaultLocale,
      apiKey: this.apiKey,
      baseURL: this.baseURL,
      maxDepth: config.maxSubagentDepth ?? 2,
      maxConcurrent: config.maxSubagentConcurrent,
      modelTierMap: config.modelTierMap,
      dynamicHarnessEnabled: this.dynamicHarnessEnabled,
      executeTerminalCommand: this.executeTerminalCommand,
      mcpManager: this.mcpManager,
      skillRegistry: this.skillRegistry,
      gitCheckpointService: this.gitCheckpointService,
      pluginManager: this.pluginManager,
      memoryService: this.memoryService,
      decisionService: this.decisionService,
      localOnlyMode: this.localOnlyMode,
      osSandboxConfig: this.osSandboxConfig,
      requestToolApproval: (sessionId, request, signal, options) =>
        this.handleSubagentToolApproval(sessionId, request, signal, options),
      askUserQuestion: (sessionId, params, signal) =>
        this.handleSubagentAskQuestion(sessionId, params, signal),
      getExperiencesForPrompt: async (query, wsRoot, sessionId) => {
        if (!this.experienceLearningEnabled) return [];
        const sessionTask = sessionId ? this.tasksBySession.get(sessionId) : undefined;
        const targetRoot =
          sessionTask?.mainWorkspaceRoot ??
          wsRoot ??
          this.workspaceRoot;
        if (this.memoryService) {
          const { pinned, relevant } = this.memoryService.getPromptMemories(targetRoot, query);
          return this.memoryService.toHarnessExperiences([...pinned, ...relevant]);
        }
        const mgr =
          this.getExperienceManagerForRoot(targetRoot) ??
          this.experienceManager;
        if (!mgr) return [];
        return await mgr.searchExperiences({ query, limit: 3 });
      },
    });

    if (!config.pluginManager) {
      const defaultPlugins = createDefaultWorkflowPlugins({
        gitCheckpointService: this.gitCheckpointService,
        skillRegistry: this.skillRegistry,
        subagentManager: this.subagentManager,
        workspaceRoot: this.workspaceRoot,
        storageDir: this.experienceStorageDir,
        getDefaultWorktreeEnabled: () => this.worktreeIsolationEnabled,
        getDefaultCheckpointEnabled: () => this.gitCheckpointEnabled,
        getWorktreeTimeoutMs: () => this.worktreeTimeoutMs,
        getExperienceLearningEnabled: () => this.experienceLearningEnabled,
        getDefaultAutoTestEnabled: () => this.autoTestEnabled,
        getDefaultTestCommand: () => this.defaultTestCommand,
        getDefaultMaxTestRetries: () => this.maxTestRetries,
        getOsSandboxConfig: () => this.getOsSandboxConfig(),
        getUserHooksConfig: () => this.getUserHooksConfig(),
        onVerificationReport: (report) => this.recordVerificationReport(report),
        executeTerminalCommand: this.executeTerminalCommand,
        getBaseCustomInstructions: () => this.customInstructions,
        experienceManagersByRoot: this.experienceManagersByRoot,
        memoryService: this.memoryService,
        getMemoryLearningMode: () => this._memoryLearningMode,
      });
      for (const p of defaultPlugins) {
        this.pluginManager.register(p);
      }
      this.pluginManager.setPluginEnabled(
        'harni.experience-learning',
        this.experienceLearningEnabled,
      );
    }

    if (this.experienceLearningEnabled) {
      this.experienceManager = this.getExperienceManagerForRoot(this.workspaceRoot);
    }

    this.stallMonitor = new SwarmStallMonitor({
      boardService: this.swarmBoardService,
      subagentManager: this.subagentManager,
      idleTimeoutMs: config.swarmStallIdleTimeoutMs,
      onStall: (payload) => {
        this.emitEvent('swarm:stall', payload);
      },
    });

    this.decisionService.setOnCallRecorded((event) => {
      this.handleDecisionCallRecorded(event);
    });
    this.bindSubagentEvents();
    this.bindSchedulerEvents();
    this.bindSwarmEvents();
    this.applyEffectiveDecisionModelConfig();

    if (this.gitCheckpointEnabled) {
      this.gitCheckpointService.pruneStaleBranches(this.workspaceRoot).catch((err) => {
        console.warn('[Engine] Initial stale branch prune non-fatal error:', err);
      });
    }
  }

  // Type-safe event emission
  public emitEvent<K extends keyof ServerToClientEvents & string>(
    event: K,
    payload: ServerToClientEvents[K],
  ): boolean {
    return this.emit(event, payload);
  }

  public getStatus(sessionId?: string): AgentStatus {
    if (sessionId) {
      return this.tasksBySession.get(sessionId)?.taskState.status ?? 'idle';
    }
    const lastSession = this.tasksBySession.get(this.lastActiveSessionId);
    if (lastSession) return lastSession.taskState.status;
    for (const task of this.tasksBySession.values()) {
      if (task.taskState.status !== 'idle' && task.taskState.status !== 'completed') {
        return task.taskState.status;
      }
    }
    return 'idle';
  }

  private getExperienceManagerForRoot(rootPath: string): ExperienceManager | undefined {
    if (!this.experienceLearningEnabled) return undefined;
    const expPlugin = this.pluginManager?.getPlugin<ExperienceLearningPlugin>('harni.experience-learning');
    if (expPlugin) {
      return expPlugin.getExperienceManagerForRoot(rootPath);
    }
    const resolvedRoot = path.resolve(rootPath);
    let mgr = this.experienceManagersByRoot.get(resolvedRoot);
    if (mgr) {
      // Re-insert to refresh recency in Map iteration order
      this.experienceManagersByRoot.delete(resolvedRoot);
      this.experienceManagersByRoot.set(resolvedRoot, mgr);
      return mgr;
    }

    const MAX_EXPERIENCE_MANAGERS = 20;
    while (this.experienceManagersByRoot.size >= MAX_EXPERIENCE_MANAGERS) {
      let evicted = false;
      for (const [key, val] of this.experienceManagersByRoot.entries()) {
        if (val !== this.experienceManager) {
          this.experienceManagersByRoot.delete(key);
          evicted = true;
          break;
        }
      }
      if (!evicted) {
        break;
      }
    }

    const hash = crypto
      .createHash('sha1')
      .update(resolvedRoot)
      .digest('hex')
      .slice(0, 12);
    const storage = path.join(
      this.experienceStorageDir || path.join(os.homedir(), '.harni', 'experiences'),
      hash,
    );
    mgr = new ExperienceManager({ storageDir: storage, maxRetained: 200 });
    this.experienceManagersByRoot.set(resolvedRoot, mgr);
    return mgr;
  }

  private isReflectionConfigLocal(): boolean {
    const cfg = this._memoryReflectionConfig;
    if (!cfg.provider) {
      return false;
    }
    return isLocalProviderConfig(cfg.provider, this._reflectionBaseUrl);
  }

  private createFastLlmCaller(
    sessionTask: SessionTask,
    provider?: BaseLLMProvider,
  ): ReflectionLlmCaller | undefined {
    if (this.reflectionLlmCaller) {
      if (this.localOnlyMode && !this.isReflectionConfigLocal()) {
        return undefined;
      }
      const caller = this.reflectionLlmCaller;
      return async (prompt: string, systemPrompt: string): Promise<string> => {
        if (this.localOnlyMode && !this.isReflectionConfigLocal()) {
          throw new LocalOnlyModeError({
            provider: this._memoryReflectionConfig.provider || 'unknown',
            baseURL: this._reflectionBaseUrl,
            purpose: 'memory reflection',
          });
        }
        return await caller(prompt, systemPrompt);
      };
    }
    if (
      sessionTask.usingCustomProvider ||
      !provider ||
      sessionTask.taskState.provider === 'antigravity' ||
      provider instanceof AntigravityProvider
    ) {
      return undefined;
    }

    const effectiveReflectionBaseUrl = provider.getBaseURL() || this.baseURL;
    if (
      this.localOnlyMode &&
      !isLocalProviderConfig(sessionTask.taskState.provider, effectiveReflectionBaseUrl)
    ) {
      return undefined;
    }

    return async (prompt: string, systemPrompt: string): Promise<string> => {
      if (this.localOnlyMode) {
        assertLocalOnlyAllowed({
          localOnlyMode: true,
          provider: sessionTask.taskState.provider,
          baseURL: effectiveReflectionBaseUrl,
          purpose: 'memory reflection',
        });
      }
      const fastModel = SubagentRegistry.resolveModel({
        explicitModel: 'fast',
        provider: sessionTask.taskState.provider,
        parentModel: sessionTask.taskState.model,
        customTierMap: sessionTask.modelTierMap,
      });
      const ephemeralSessionId = `__fast_llm_${sessionTask.sessionId}_${crypto.randomUUID()}`;

      const fastProvider = ProviderFactory.create(sessionTask.taskState.provider, {
        apiKey: provider.getApiKey() || this.apiKey,
        baseURL: effectiveReflectionBaseUrl,
        model: fastModel,
        thinkingDepth: 'low',
        maxTokens: 2048,
        anthropicOAuth: sessionTask.anthropicOAuth,
        openaiOAuth: sessionTask.openaiOAuth,
        openaiAccountId: sessionTask.openaiAccountId,
        localOnlyMode: this.localOnlyMode,
        workspaceRoot: sessionTask.workspaceRoot,
        sessionId: ephemeralSessionId,
      });

      const timeoutController = new AbortController();
      const timer = setTimeout(() => timeoutController.abort(), 25_000);
      const taskSignal = sessionTask.abortController?.signal;
      const onTaskAbort = () => timeoutController.abort();

      if (taskSignal?.aborted) {
        timeoutController.abort();
      } else {
        taskSignal?.addEventListener('abort', onTaskAbort, { once: true });
      }

      try {
        const comp = await fastProvider.streamCompletion(
          [
            {
              id: `msg_fast_${Date.now()}`,
              role: 'user',
              content: prompt,
              timestamp: Date.now(),
            },
          ],
          systemPrompt,
          [],
          () => {},
          timeoutController.signal,
        );
        return comp.text;
      } finally {
        clearTimeout(timer);
        taskSignal?.removeEventListener('abort', onTaskAbort);
      }
    };
  }

  private recordApprovalRejectionFeedback(
    sessionTask: SessionTask,
    toolName: string,
    args: Record<string, unknown>,
    feedback?: string,
    signal?: AbortSignal,
    provider?: BaseLLMProvider,
  ): void {
    const trimmed = feedback?.trim();
    if (
      !trimmed ||
      trimmed === 'Task cancelled by user' ||
      trimmed === 'Superseded by new prompt'
    ) {
      return;
    }
    const expPlugin = this.pluginManager.getPlugin<ExperienceLearningPlugin>(
      'harni.experience-learning',
    );
    if (!expPlugin) return;
    expPlugin.recordApprovalFeedback(
      this.createPluginContext(sessionTask, signal, provider),
      {
        toolName,
        argumentsSummary: JSON.stringify(args ?? {}).slice(0, 300),
        feedback: trimmed,
      },
    );
  }

  private bindCompactionFlusher(sessionTask: SessionTask): void {
    if (!this.compactionFlusher) {
      sessionTask.contextManager.setOnMessagesPruned(undefined);
      return;
    }
    const flusher = this.compactionFlusher;
    sessionTask.contextManager.setOnMessagesPruned((prunedMessages) => {
      if (!this.experienceLearningEnabled) return;
      const targetRoot = sessionTask.mainWorkspaceRoot || sessionTask.workspaceRoot;
      const llmCaller = this.createFastLlmCaller(sessionTask, sessionTask.lastProvider);
      flusher.enqueue({
        sessionId: sessionTask.sessionId,
        workspaceRoot: targetRoot,
        prunedMessages,
        mode: this._memoryLearningMode,
        llmCaller,
        onLearned: (result) => {
          if (result.learnedMemories.length > 0) {
            this.emitEvent('memory:learned', {
              sessionId: sessionTask.sessionId,
              taskId: sessionTask.taskState.id,
              summary: result.summary,
              memories: result.learnedMemories.map((m) => ({
                id: m.id,
                title: m.title,
                category: m.category,
                scope: m.scope,
                source: m.source,
              })),
            });
          }
        },
      });
    });
  }

  private createPluginContext(
    sessionTask: SessionTask,
    signal?: AbortSignal,
    provider?: BaseLLMProvider,
  ): WorkflowPluginContext {
    const fastLlmCaller = this.createFastLlmCaller(sessionTask, provider);
    return {
      sessionId: sessionTask.sessionId,
      taskId: sessionTask.taskState.id,
      isSubagent: false,
      taskState: sessionTask.taskState,
      signal: signal ?? sessionTask.abortController?.signal,
      getWorkspaceRoot: () => sessionTask.workspaceRoot,
      setWorkspaceRoot: (
        newRoot: string,
        meta?: { isWorktree?: boolean; branch?: string },
      ) => {
        sessionTask.workspaceRoot = path.resolve(newRoot);
        if (meta?.isWorktree !== undefined) {
          sessionTask.isWorktree = meta.isWorktree;
        }
        if (meta?.branch !== undefined) {
          sessionTask.worktreeBranch = meta.branch;
        }
        if (sessionTask.isWorktree) {
          sessionTask.taskState.isWorktree = true;
          sessionTask.taskState.worktreePath = sessionTask.workspaceRoot;
          sessionTask.taskState.worktreeBranch = sessionTask.worktreeBranch;
        }
        this.syncTaskState(sessionTask);
      },
      getMainWorkspaceRoot: () => sessionTask.mainWorkspaceRoot || this.workspaceRoot,
      getPluginState: <T>(pluginId: string, initializer?: () => T): T => {
        let s = sessionTask.pluginStates.get(pluginId) as T;
        if (s === undefined && initializer) {
          s = initializer();
          sessionTask.pluginStates.set(pluginId, s);
        }
        return s;
      },
      setPluginState: <T>(pluginId: string, state: T): void => {
        sessionTask.pluginStates.set(pluginId, state);
      },
      addMessage: (message: ChatMessage) => {
        sessionTask.contextManager.addMessage(message);
        this.syncTaskState(sessionTask);
      },
      getMessages: () => sessionTask.contextManager.getMessages(),
      setStatus: (status: AgentStatus) => {
        this.setStatus(sessionTask, status);
      },
      syncTaskState: () => {
        this.syncTaskState(sessionTask);
      },
      emitEvent: <K extends keyof ServerToClientEvents & string>(
        event: K,
        payload: ServerToClientEvents[K],
      ) => {
        this.emitEvent(event, payload);
      },
      invokeLLM: async (prompt: string, systemPrompt?: string): Promise<string> => {
        if (!provider) {
          throw new Error('LLM Provider not initialized in plugin context');
        }
        if (provider instanceof AntigravityProvider || provider.providerType === 'antigravity') {
          throw new Error('Direct non-agent LLM completion is disabled for Antigravity provider');
        }
        const comp = await provider.streamCompletion(
          [
            {
              id: `msg_invoke_${Date.now()}`,
              role: 'user',
              content: prompt,
              timestamp: Date.now(),
            },
          ],
          systemPrompt ||
            'You are an expert evaluator assessing and comparing code solution candidates.',
          [],
          () => {},
          sessionTask.abortController?.signal,
        );
        return comp.text;
      },
      ...(fastLlmCaller
        ? {
            invokeFastLLM: (prompt: string, systemPrompt?: string): Promise<string> =>
              fastLlmCaller(
                prompt,
                systemPrompt ||
                  'You are a concise, accurate memory extraction and consolidation assistant.',
              ),
          }
        : {}),
      requestToolApproval: async (
        toolCall: import('@harni/types').ToolCall,
        approvalOptions?: { force?: boolean },
      ) => {
        if (this.autoApprove && !approvalOptions?.force) {
          return { approved: true };
        }
        const approvalSignal = signal ?? sessionTask.abortController?.signal;
        if (approvalSignal?.aborted) {
          return { approved: false, feedback: 'Task cancelled by user' };
        }
        this.setStatus(sessionTask, 'waiting_approval');
        const res = await new Promise<{ approved: boolean; feedback?: string }>((resolve) => {
          let settled = false;
          const finish = (result: { approved: boolean; feedback?: string }) => {
            if (settled) return;
            settled = true;
            approvalSignal?.removeEventListener('abort', onAbort);
            if (sessionTask.pendingApproval?.toolCallId === toolCall.id) {
              sessionTask.pendingApproval = null;
            }
            resolve(result);
          };
          const onAbort = () => {
            finish({ approved: false, feedback: 'Task cancelled by user' });
          };
          if (approvalSignal?.aborted) {
            onAbort();
            return;
          }
          approvalSignal?.addEventListener('abort', onAbort, { once: true });
          sessionTask.pendingApproval = {
            toolCallId: toolCall.id,
            resolve: (approved, feedback) => finish({ approved, feedback }),
          };
        });
        if (!res.approved) {
          this.recordApprovalRejectionFeedback(
            sessionTask,
            toolCall.name,
            toolCall.arguments,
            res.feedback,
            approvalSignal,
            provider,
          );
        }
        return res;
      },
      notifyCodeModified: (filePath?: string) => {
        sessionTask.codeModified = true;
        sessionTask.hasModifiedCodeInTask = true;
        if (filePath) {
          sessionTask.modifiedFiles.add(filePath);
          const expPlugin =
            this.pluginManager.getPlugin<ExperienceLearningPlugin>('harni.experience-learning');
          if (expPlugin) {
            expPlugin.recordModifiedFile(
              this.createPluginContext(sessionTask, signal, provider),
              filePath,
            );
          }
        }
        const autoTestPlugin =
          this.pluginManager.getPlugin<AutoTestRepairPlugin>('harni.auto-test-repair');
        if (autoTestPlugin) {
          autoTestPlugin.markCodeModified(
            this.createPluginContext(sessionTask, signal, provider),
            filePath,
          );
        }
      },
      notifyDiagnostics: (diag) => {
        this.emitEvent('file:diagnostics', {
          ...diag,
          sessionId: sessionTask.sessionId,
          taskId: sessionTask.taskState.id,
        });
      },
      notifyTerminalData: (data: string) => {
        this.emitEvent('terminal:data', {
          data: redactSecrets(data).text,
          sessionId: sessionTask.sessionId,
        });
      },
      isSubagentsEnabled: () => sessionTask.subagentsEnabled !== false,
      isStrictOrchestrationEnabled: () => sessionTask.strictOrchestration === true,
      isMcpToolAllowedReadOnly: (toolName: string) =>
        this.mcpManager.getTool(toolName)
          ? this.mcpManager.isToolAllowedForReadOnly(toolName)
          : true,
      isReadOnlySubagentType: (typeName: string) => {
        const def = this.subagentManager.getRegistry().get(typeName);
        if (!def || def.enableWriteTools !== false) {
          return false;
        }
        const allowed = def.allowedTools?.map((t) => this.toolRegistry.resolveToolName(t)) ?? [];
        return (
          !allowed.includes('run_command') &&
          !allowed.includes('write_file') &&
          !allowed.includes('edit_file')
        );
      },
      getAutoTestConfig: () => sessionTask.autoTestConfig,
      getFileScopePolicy: () => sessionTask.fileScopePolicy,
      getModifiedFiles: () => Array.from(sessionTask.modifiedFiles),
    };
  }

  public getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  public setWorkspaceRoot(newRoot: string): void {
    this.workspaceRoot = path.resolve(newRoot);
    this.mcpManager.setWorkspaceRoot(this.workspaceRoot);
    this.subagentManager.setWorkspaceRoot(this.workspaceRoot);
    if (this.experienceLearningEnabled) {
      this.experienceManager = this.getExperienceManagerForRoot(this.workspaceRoot);
    }
  }

  public getSubagentManager(): SubagentManager {
    return this.subagentManager;
  }

  public setSubagentModelTierMap(map: Partial<Record<SubagentModelTier, string>>): void {
    this.subagentManager.setModelTierMap(map);
  }

  public getSubagentModelTierMap(): Partial<Record<SubagentModelTier, string>> {
    return this.subagentManager.getModelTierMap();
  }

  public getGitCheckpointService(): GitCheckpointService {
    return this.gitCheckpointService;
  }

  public getSchedulerService(): SchedulerService {
    return this.schedulerService;
  }

  public getSwarmBoardService(): SwarmBoardService {
    return this.swarmBoardService;
  }

  public setQuotaProvider(fn: () => Promise<ModelQuotaResponse | null>): void {
    this.quotaProvider = fn;
    this.subagentManager.setQuotaProvider(fn);
  }

  public postUserSwarmMessage(
    sessionId: string,
    content: string,
    channel?: string,
  ): SwarmMessage {
    return this.swarmBoardService.postMessage({
      sessionId,
      sender: 'user',
      content,
      channel: channel || 'main',
      kind: 'user',
    });
  }

  public async switchSwarmMemberModel(
    sessionId: string,
    name: string,
    model: string,
  ): Promise<{ success: boolean; subagentId?: string; model: string; message: string }> {
    const member = this.swarmBoardService.resolveMember(sessionId, name);
    if (!member) {
      return {
        success: false,
        model,
        message: `Swarm member '${name}' not found in session '${sessionId}'.`,
      };
    }

    const res = await this.subagentManager.switchSubagentModel(
      member.subagentId,
      model,
      sessionId,
    );
    if (res.success) {
      this.swarmBoardService.updateMemberModel(sessionId, member.subagentId, model);
      this.swarmBoardService.postMessage({
        sessionId,
        sender: 'user',
        content: `Swarm member '${member.name}' switched model to '${model}'${res.resumed ? ' and resumed work.' : '.'}`,
        channel: 'main',
      });
    }
    return {
      success: res.success,
      subagentId: member.subagentId,
      model,
      message: res.message,
    };
  }

  public async manageSwarmWorktree(
    sessionId: string,
    subagentId: string,
    action: 'merge' | 'discard',
    commitMessage?: string,
    options?: {
      verifyBeforeMerge?: boolean;
      force?: boolean;
      stages?: VerificationStageName[];
    },
  ): Promise<WorktreeMergeResult> {
    let verificationReport: VerificationReport | undefined;
    if (
      action === 'merge' &&
      options?.verifyBeforeMerge !== false &&
      options?.force !== true
    ) {
      const instance = this.subagentManager.getInstance(subagentId);
      const instanceInfo =
        instance && instance.sessionId === sessionId ? instance.getInfo() : undefined;
      const memberInfo = this.swarmBoardService
        .getBoardState(sessionId)
        .members.find((m) => m.subagentId === subagentId);
      const wtPath = instanceInfo?.worktreePath || memberInfo?.worktreePath;

      if (wtPath) {
        verificationReport = await this.runVerification(wtPath, {
          stages: options?.stages,
          failFast: true,
        });
        if (!verificationReport.passed) {
          const failedStageLabel = verificationReport.failedStage || 'unknown';
          const failedSummary = verificationReport.stages.find(
            (s) => s.status === 'failed',
          )?.errorSummary;
          return {
            success: false,
            blockedByVerification: true,
            verificationReport,
            message: `合併前統一驗證未通過（失敗階段: ${failedStageLabel}），已阻擋 Swarm Worktree 合併。${failedSummary ? `\n${failedSummary}` : ''}`,
          };
        }
      }
    }

    const res =
      action === 'merge'
        ? await this.subagentManager.mergeSubagentWorktree(subagentId, commitMessage, sessionId)
        : await this.subagentManager.discardSubagentWorktree(subagentId, sessionId);

    if (res.success) {
      this.swarmBoardService.updateMemberWorktree(sessionId, subagentId, undefined, undefined);
    }
    return verificationReport ? { ...res, verificationReport } : res;
  }

  public setSwarmPlan(sessionId: string, plan: SwarmPlanOverview): SwarmBoardState {
    return this.swarmBoardService.setPlan(sessionId, plan);
  }

  public getMemoryService(): MemoryService | undefined {
    return this.memoryService;
  }

  public getMemoryLearningMode(): MemoryLearningMode {
    return this._memoryLearningMode;
  }

  public setMemoryLearningMode(mode: MemoryLearningMode): void {
    this._memoryLearningMode = mode;
  }

  public async checkMemoryStaleness(
    workspaceRoot?: string,
  ): Promise<MemoryStalenessReport> {
    if (!this.memoryService) {
      return {
        checkedCount: 0,
        staleCount: 0,
        verifiedCount: 0,
        staleIds: [],
      };
    }
    const checker = new MemoryStalenessChecker(
      this.memoryService,
      this.gitCheckpointService,
    );
    return checker.checkWorkspaceStaleness(workspaceRoot || this.workspaceRoot);
  }

  public async verifyMemory(
    id: string,
    workspaceRoot?: string,
  ): Promise<MemoryItem | null> {
    if (!this.memoryService) {
      return null;
    }
    const checker = new MemoryStalenessChecker(
      this.memoryService,
      this.gitCheckpointService,
    );
    return checker.verifyMemory(id, workspaceRoot || this.workspaceRoot);
  }

  public async promoteMemory(
    id: string,
    target: MemoryPromoteTarget,
    workspaceRoot?: string,
  ): Promise<MemoryPromoteResult> {
    if (!this.memoryService) {
      throw new Error('MemoryService is not initialized.');
    }
    const promoter = new MemoryPromoter(this.memoryService, this.skillRegistry);
    return promoter.promote(id, target, workspaceRoot || this.workspaceRoot);
  }

  public getMemoryEmbeddingConfig(): MemoryEmbeddingPublicConfig {
    if (!this.memoryService) {
      return {
        enabled: false,
        provider: 'openai',
        baseURL: '',
        model: '',
        hasApiKey: false,
      };
    }
    return this.memoryService.getEmbeddingPublicConfig();
  }

  private applyEffectiveMemoryEmbeddingConfig(): void {
    if (!this.memoryService || !this.rawMemoryEmbeddingConfig) {
      return;
    }
    const raw = this.rawMemoryEmbeddingConfig;
    const shouldBlock =
      this.localOnlyMode &&
      raw.enabled &&
      !isLocalProviderConfig(raw.provider, raw.baseURL);

    const effectiveConfig: MemoryEmbeddingConfig = shouldBlock
      ? { ...raw, enabled: false }
      : { ...raw };

    this.memoryService.setEmbeddingConfig(effectiveConfig);
  }

  private applyEffectiveDecisionModelConfig(): void {
    const raw = this.rawDecisionModelConfig;
    const blockedByLocalOnly =
      this.localOnlyMode &&
      !isLocalProviderConfig(raw.provider, raw.baseURL);

    this.decisionService.updateConfig(
      {
        ...raw,
        features: { ...raw.features },
      },
      blockedByLocalOnly,
      this.localOnlyMode,
    );
  }

  public setLocalOnlyMode(enabled: boolean): void {
    this.localOnlyMode = Boolean(enabled);
    this.mcpManager.setLocalOnlyMode(this.localOnlyMode);
    this.subagentManager?.setLocalOnlyMode(this.localOnlyMode);
    this.decisionService.setLocalOnlyMode(this.localOnlyMode);
    this.applyEffectiveMemoryEmbeddingConfig();
    this.applyEffectiveDecisionModelConfig();
  }

  public isLocalOnlyMode(): boolean {
    return this.localOnlyMode;
  }

  private mergeBlockedLocalhostPorts(ports?: readonly number[]): number[] {
    const merged = new Set<number>(this.protectedLocalhostPorts);
    if (Array.isArray(ports)) {
      for (const p of ports) {
        if (Number.isInteger(p) && p >= 1 && p <= 65535) {
          merged.add(p);
        }
      }
    }
    return Array.from(merged);
  }

  public setSandboxBlockedLocalhostPorts(ports: readonly number[]): void {
    this.protectedLocalhostPorts = Array.from(
      new Set(ports.filter((p) => Number.isInteger(p) && p >= 1 && p <= 65535)),
    );
    const mergedPorts = this.mergeBlockedLocalhostPorts(
      this.osSandboxConfig.blockedLocalhostPorts,
    );
    this.osSandboxConfig = normalizeOsSandboxConfig({
      ...this.osSandboxConfig,
      blockedLocalhostPorts: mergedPorts,
    });
    this.subagentManager?.setOsSandboxConfig(this.osSandboxConfig);
  }

  public getOsSandboxConfig(): NormalizedOsSandboxConfig {
    return {
      ...this.osSandboxConfig,
      allowedDomains: [...this.osSandboxConfig.allowedDomains],
      additionalWritablePaths: [...this.osSandboxConfig.additionalWritablePaths],
      deniedReadPaths: [...this.osSandboxConfig.deniedReadPaths],
      ...(this.osSandboxConfig.blockedLocalhostPorts
        ? { blockedLocalhostPorts: [...this.osSandboxConfig.blockedLocalhostPorts] }
        : {}),
    };
  }

  public setOsSandboxConfig(config: Partial<OsSandboxConfig>): NormalizedOsSandboxConfig {
    const envSandboxBinary = process.env.HARNI_SANDBOX_BINARY?.trim();
    const merged: Partial<OsSandboxConfig> = {
      ...this.osSandboxConfig,
      ...config,
    };
    const mergedPorts = this.mergeBlockedLocalhostPorts(config.blockedLocalhostPorts);
    if (mergedPorts.length > 0) {
      merged.blockedLocalhostPorts = mergedPorts;
    } else {
      delete merged.blockedLocalhostPorts;
    }
    if (!config.binaryPath && !this.osSandboxConfig.binaryPath && envSandboxBinary) {
      merged.binaryPath = envSandboxBinary;
    }
    this.osSandboxConfig = normalizeOsSandboxConfig(merged);
    this.subagentManager?.setOsSandboxConfig(this.osSandboxConfig);
    return this.getOsSandboxConfig();
  }

  public getOsSandboxCapabilities(): OsSandboxCapabilities {
    return detectOsSandboxCapabilities(this.osSandboxConfig);
  }

  public getOsSandboxStatus(): OsSandboxStatusResponse {
    const config = this.getOsSandboxConfig();
    return {
      config,
      capabilities: detectOsSandboxCapabilities(config),
    };
  }

  public getUserHooksConfig(): NormalizedUserHooksConfig {
    return {
      ...this.userHooksConfig,
      hooks: this.userHooksConfig.hooks.map((h) => ({
        ...h,
        ...(h.env ? { env: { ...h.env } } : {}),
      })),
    };
  }

  public setUserHooksConfig(config: Partial<UserHooksConfig>): NormalizedUserHooksConfig {
    this.userHooksConfig = normalizeUserHooksConfig(config);
    return this.getUserHooksConfig();
  }

  public getUserHooksStatus(workspaceRoot?: string): UserHooksStatusResponse {
    const config = this.getUserHooksConfig();
    const targetRoot = path.resolve(workspaceRoot || this.workspaceRoot);
    const plugin = this.pluginManager.getPlugin<UserHooksPlugin>('harni.user-hooks');
    return {
      pluginEnabled: this.pluginManager.isPluginEnabled('harni.user-hooks'),
      config,
      workspaceHooks: inspectWorkspaceHooks(targetRoot, config.defaultTimeoutMs),
      recentExecutions: plugin ? plugin.getRecentExecutions() : [],
    };
  }

  public async testUserHookRule(
    request: HookTestRequest,
    workspaceRoot?: string,
  ): Promise<HookTestResponse> {
    const targetRoot = path.resolve(workspaceRoot || this.workspaceRoot);
    const plugin =
      this.pluginManager.getPlugin<UserHooksPlugin>('harni.user-hooks') ??
      new UserHooksPlugin({
        getHooksConfig: () => this.getUserHooksConfig(),
        getOsSandboxConfig: () => this.getOsSandboxConfig(),
      });
    return await plugin.testHookRule(request, targetRoot);
  }

  public clearUserHookHistory(): void {
    const plugin = this.pluginManager.getPlugin<UserHooksPlugin>('harni.user-hooks');
    plugin?.clearRecentExecutions();
  }

  public setMemoryEmbeddingConfig(config: MemoryEmbeddingConfig): void {
    this.rawMemoryEmbeddingConfig = { ...config };
    this.applyEffectiveMemoryEmbeddingConfig();
  }

  public setDecisionModelConfig(
    config: DecisionModelConfig,
    meta?: {
      hasOwnApiKey?: boolean;
      hasSharedGeminiKey?: boolean;
      hasSharedProviderKey?: boolean;
    },
  ): void {
    this.rawDecisionModelConfig = {
      ...config,
      features: { ...config.features },
    };
    const sharedProviderKeyFlag =
      meta?.hasSharedProviderKey ??
      (config.provider === 'gemini' ? meta?.hasSharedGeminiKey ?? false : false);
    this.decisionKeyMeta = {
      hasOwnApiKey:
        meta?.hasOwnApiKey ??
        Boolean(
          !(config.useSharedProviderKey ?? config.useSharedGeminiKey) &&
            config.apiKey?.trim(),
        ),
      hasSharedGeminiKey:
        config.provider === 'gemini'
          ? meta?.hasSharedGeminiKey ?? sharedProviderKeyFlag
          : meta?.hasSharedGeminiKey ?? false,
      hasSharedProviderKey: sharedProviderKeyFlag,
    };
    this.applyEffectiveDecisionModelConfig();
  }

  public getDecisionModelPublicConfig(): DecisionModelPublicConfig {
    return this.decisionService.getPublicConfig(this.decisionKeyMeta);
  }

  public getDecisionService(): DecisionService {
    return this.decisionService;
  }

  public setDecisionStatsPersistenceAdapter(
    adapter?: DecisionStatsPersistenceAdapter,
  ): void {
    this.decisionService.setStatsPersistenceAdapter(adapter);
  }

  public setSessionUsagePersistenceAdapter(
    adapter?: SessionUsagePersistenceAdapter,
  ): void {
    this.usageTrackingService.setPersistenceAdapter(adapter);
  }

  public getPendingApprovalToolCallId(sessionId = 'default'): string | null {
    return this.tasksBySession.get(sessionId)?.pendingApproval?.toolCallId ?? null;
  }

  public getDecisionStats(options?: {
    recentLimit?: number;
  }): DecisionStatsSnapshot {
    return this.decisionService.getStats(options);
  }

  public resetDecisionStats(): void {
    this.decisionService.resetStats();
    this.usageTrackingService.resetDecisionUsageInSessions();
    for (const sessionTask of this.tasksBySession.values()) {
      sessionTask.decisionUsage = createEmptyDecisionLayerUsage();
      if (sessionTask.taskState) {
        this.syncTaskState(sessionTask);
      }
    }
  }

  private resetSessionUsageCounters(sessionTask: SessionTask): void {
    this.usageTrackingService.resetSessionCounters(sessionTask);
  }

  private hydrateSessionUsageCounters(sessionTask: SessionTask, sessionId: string): void {
    this.usageTrackingService.hydrateSessionCounters(sessionTask, sessionId);
  }

  private handleDecisionCallRecorded(event: DecisionCallEventInput): void {
    if (event.feature === 'connectionTest' || !event.sessionId) {
      return;
    }
    const sessionTask = this.tasksBySession.get(event.sessionId);
    if (!sessionTask) {
      return;
    }
    this.usageTrackingService.recordDecisionCall(
      sessionTask,
      event,
      this.rawDecisionModelConfig.provider,
      this.rawDecisionModelConfig.baseURL,
    );
    if (sessionTask.taskState) {
      this.syncTaskState(sessionTask);
    }
  }

  private buildSessionUsageBreakdown(sessionTask: SessionTask): TaskUsageBreakdown {
    return this.usageTrackingService.buildSessionUsageBreakdown({
      sessionId: sessionTask.sessionId,
      taskId: sessionTask.taskState?.id,
      prompt: sessionTask.taskState?.prompt,
      provider: sessionTask.taskState?.provider ?? this.defaultProvider,
      model: sessionTask.taskState?.model ?? this.defaultModel ?? '',
      defaultBaseURL: this.baseURL,
      contextTokenUsage: sessionTask.contextManager?.getTokenUsage() || {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
      },
      counters: sessionTask,
    });
  }

  public getUsageLayerSummary(options?: { limit?: number }): UsageLayerSummary {
    const liveSessions = Array.from(this.tasksBySession.values()).map((sessionTask) => ({
      sessionId: sessionTask.sessionId,
      hasTaskState: Boolean(sessionTask.taskState),
      existingBreakdown: sessionTask.taskState?.usageBreakdown,
      buildBreakdown: () => this.buildSessionUsageBreakdown(sessionTask),
    }));
    const decisionTotals = this.decisionService.getStats({ recentLimit: 1 }).totals;
    return this.usageTrackingService.getUsageLayerSummary(liveSessions, decisionTotals, options);
  }

  public resetUsageStats(): UsageLayerSummary {
    this.usageTrackingService.clearAllPersistedUsage();
    for (const sessionTask of this.tasksBySession.values()) {
      this.resetSessionUsageCounters(sessionTask);
      if (sessionTask.taskState) {
        sessionTask.taskState.usageBreakdown =
          this.buildSessionUsageBreakdown(sessionTask);
      }
    }
    this.decisionService.resetStats();
    return this.getUsageLayerSummary();
  }

  public async testDecisionConnection(
    override?: {
      provider?: DecisionProviderType;
      authMode?: DecisionAuthMode;
      apiKey?: string;
      baseURL?: string;
      model?: string;
      timeoutMs?: number;
    },
    signal?: AbortSignal,
  ): Promise<DecisionTestResult> {
    const effectiveProvider = isDecisionProviderType(override?.provider)
      ? override.provider
      : this.rawDecisionModelConfig.provider;
    const isSameProvider = effectiveProvider === this.rawDecisionModelConfig.provider;
    const effectivePreset = getDecisionProviderPreset(effectiveProvider);
    const effectiveBaseURL =
      override?.baseURL?.trim() ||
      (isSameProvider
        ? this.rawDecisionModelConfig.baseURL
        : effectivePreset.defaultBaseURL);
    const effectiveModel =
      override?.model?.trim() ||
      (isSameProvider
        ? this.rawDecisionModelConfig.model
        : effectivePreset.defaultModel);
    if (this.localOnlyMode && !isLocalProviderConfig(effectiveProvider, effectiveBaseURL)) {
      const blockedMsg = `Local-Only Mode blocked decision model connection test for provider '${effectiveProvider}'`;
      this.decisionService.recordCallEvent({
        feature: 'connectionTest',
        provider: effectiveProvider,
        model: effectiveModel,
        outcome: 'failure',
        latencyMs: 0,
        errorType: 'local_only_blocked',
        errorMessage: blockedMsg,
      });
      return {
        ok: false,
        model: effectiveModel,
        latencyMs: 0,
        error: blockedMsg,
      };
    }
    return this.decisionService.testConnection(override, signal);
  }

  public getMemoryReflectionConfig(): MemoryReflectionModelConfig {
    return { ...this._memoryReflectionConfig };
  }

  public setMemoryReflectionConfig(
    config: MemoryReflectionModelConfig & { baseURL?: string },
  ): void {
    const provider = config.provider?.trim();
    const model = config.model?.trim();
    const baseURL = config.baseURL?.trim();
    if (!provider) {
      this._memoryReflectionConfig = {};
      this._reflectionBaseUrl = undefined;
      return;
    }
    this._memoryReflectionConfig = {
      provider,
      ...(model ? { model } : {}),
    };
    if (config.baseURL !== undefined) {
      this._reflectionBaseUrl = baseURL || undefined;
    }
  }

  public setReflectionLlmCaller(caller?: ReflectionLlmCaller, baseURL?: string): void {
    this.reflectionLlmCaller = caller;
    if (!caller) {
      this._reflectionBaseUrl = undefined;
    } else if (baseURL !== undefined) {
      this._reflectionBaseUrl = baseURL.trim() || undefined;
    }
  }

  public async reindexMemoryEmbeddings(
    workspaceRoot?: string,
  ): Promise<{ indexedCount: number; failedCount: number }> {
    if (!this.memoryService) {
      return { indexedCount: 0, failedCount: 0 };
    }
    return this.memoryService.reindexEmbeddings(workspaceRoot || this.workspaceRoot);
  }

  public searchMemoryEpisodes(options: {
    query: string;
    workspaceRoot?: string;
    excludeSessionId?: string;
    limit?: number;
  }): EpisodicRecallItem[] {
    if (!this.memoryService) {
      return [];
    }
    return this.memoryService.searchEpisodes({
      ...options,
      workspaceRoot: options.workspaceRoot ?? this.workspaceRoot,
    });
  }

  public getActiveWorktreePaths(): string[] {
    const paths = new Set<string>();
    for (const task of this.tasksBySession.values()) {
      if (task.isWorktree && task.workspaceRoot) {
        paths.add(path.resolve(task.workspaceRoot));
      }
    }
    for (const inst of this.subagentManager.getAllInstances()) {
      if (inst.worktreePath) {
        paths.add(path.resolve(inst.worktreePath));
      }
    }
    for (const wt of this.listActiveWorktrees()) {
      if (wt.worktreePath) {
        paths.add(path.resolve(wt.worktreePath));
      }
    }
    return Array.from(paths);
  }

  /**
   * Aggregate all active session and swarm/subagent worktrees, deduplicated by worktreePath
   */
  public listActiveWorktrees(): WorktreeTargetInfo[] {
    const targets: WorktreeTargetInfo[] = [];
    const seenPaths = new Set<string>();
    const seenSubagentIds = new Set<string>();

    // 1. Collect Swarm / Subagent worktrees first so they retain kind: 'swarm' and parent sessionId
    for (const inst of this.subagentManager.getAllInstances()) {
      seenSubagentIds.add(inst.id);
      if (!inst.worktreePath) continue;
      const resolved = path.resolve(inst.worktreePath);
      if (seenPaths.has(resolved)) continue;
      seenPaths.add(resolved);
      targets.push({
        id: `swarm:${inst.sessionId}:${inst.id}`,
        kind: 'swarm',
        label: inst.alias || inst.role || inst.id,
        sessionId: inst.sessionId,
        subagentId: inst.id,
        branch: inst.worktreeBranch || `harni/task-${inst.id}`,
        worktreePath: resolved,
      });
    }

    for (const board of this.swarmBoardService.listBoards()) {
      for (const member of board.members) {
        seenSubagentIds.add(member.subagentId);
        if (!member.worktreePath) continue;
        const resolved = path.resolve(member.worktreePath);
        if (seenPaths.has(resolved)) continue;
        seenPaths.add(resolved);
        targets.push({
          id: `swarm:${board.sessionId}:${member.subagentId}`,
          kind: 'swarm',
          label: member.name || member.role || member.subagentId,
          sessionId: board.sessionId,
          subagentId: member.subagentId,
          branch: member.worktreeBranch || `harni/task-${member.subagentId}`,
          worktreePath: resolved,
        });
      }
    }

    // 2. Collect Session worktrees from GitCheckpointService
    for (const wt of this.gitCheckpointService.listActiveWorktrees()) {
      if (!wt.worktreePath) continue;
      if (seenSubagentIds.has(wt.sessionId)) continue;
      const resolved = path.resolve(wt.worktreePath);
      if (seenPaths.has(resolved)) continue;
      seenPaths.add(resolved);
      targets.push({
        id: `session:${wt.sessionId}`,
        kind: 'session',
        label: wt.branch || wt.sessionId,
        sessionId: wt.sessionId,
        branch: wt.branch || `harni/task-${wt.sessionId}`,
        worktreePath: resolved,
      });
    }

    // 3. Fallback for active session tasks marked as worktree
    for (const task of this.tasksBySession.values()) {
      if (!task.isWorktree || !task.workspaceRoot) continue;
      const resolved = path.resolve(task.workspaceRoot);
      if (seenPaths.has(resolved)) continue;
      seenPaths.add(resolved);
      targets.push({
        id: `session:${task.sessionId}`,
        kind: 'session',
        label: task.worktreeBranch || task.sessionId,
        sessionId: task.sessionId,
        branch: task.worktreeBranch || `harni/task-${task.sessionId}`,
        worktreePath: resolved,
      });
    }

    return targets;
  }

  /**
   * Create a Pull Request from an isolated worktree
   */
  public async createWorktreePullRequest(
    params: CreatePullRequestParams,
  ): Promise<CreatePullRequestResult> {
    if (this.localOnlyMode) {
      throw new LocalOnlyModeError({
        provider: 'git',
        purpose: 'create pull request (git push / gh pr create)',
      });
    }
    return this.gitCheckpointService.createPullRequestFromWorktree(params);
  }

  private bindSwarmEvents(): void {
    this.swarmBoardService.on('swarm:updated', (board) => {
      this.emitEvent('swarm:updated', board);
    });
    this.swarmBoardService.on('swarm:message', (msg: SwarmMessage) => {
      this.emitEvent('swarm:message', msg);

      if (
        msg.sender === 'coordinator' &&
        msg.kind === 'done' &&
        msg.mentions.length === 0
      ) {
        this.stallMonitor.disarm(msg.sessionId);
      } else if (msg.kind !== 'stall') {
        this.stallMonitor.recordActivity(msg.sessionId);
      }

      const hasAll = msg.mentions.some((m) => m.toLowerCase() === 'all');
      const channelMentions = extractChannelMentions(msg.content);
      const channelMentionSet = new Set(channelMentions.map((c) => c.toLowerCase()));
      const msgChannelLower = (msg.channel || 'main').toLowerCase();
      const members = this.swarmBoardService.listMembers(msg.sessionId);
      const channels = this.swarmBoardService.listChannels(msg.sessionId);
      const targetChannel = channels.find((c) => c.name.toLowerCase() === msgChannelLower);
      const notifiedSubagents = new Set<string>();
      let notifyCoordinator = false;

      if (hasAll) {
        if (msg.sender !== 'coordinator') {
          notifyCoordinator = true;
        }
        const restrictToChannelMembers =
          Boolean(targetChannel) &&
          ((targetChannel!.name.toLowerCase() !== 'main' &&
            targetChannel!.name.toLowerCase() !== 'general') ||
            targetChannel!.members.length > 0);
        const channelMemberNames = restrictToChannelMembers
          ? new Set(targetChannel!.members.map((n) => n.toLowerCase()))
          : undefined;

        for (const member of members) {
          if (
            member.subagentId !== msg.senderSubagentId &&
            member.status !== 'cancelled'
          ) {
            if (restrictToChannelMembers) {
              const memberChannels = new Set(
                ['main', ...(member.channels ?? [])].map((c) => c.toLowerCase()),
              );
              const isSubscribed =
                channelMemberNames!.has(member.name.toLowerCase()) ||
                memberChannels.has(msgChannelLower);
              if (!isSubscribed) {
                continue;
              }
            }
            notifiedSubagents.add(member.subagentId);
          }
        }
      } else {
        for (const tag of msg.mentions) {
          if (tag.toLowerCase() === 'coordinator') {
            if (msg.sender !== 'coordinator') {
              notifyCoordinator = true;
            }
            continue;
          }
          const matchedMembers = this.swarmBoardService.resolveMembersByMention(
            msg.sessionId,
            tag,
          );
          for (const member of matchedMembers) {
            if (
              member.subagentId !== msg.senderSubagentId &&
              member.status !== 'cancelled'
            ) {
              notifiedSubagents.add(member.subagentId);
            }
          }
        }

        if (channelMentionSet.size > 0) {
          for (const member of members) {
            if (
              member.subagentId === msg.senderSubagentId ||
              member.status === 'cancelled'
            ) {
              continue;
            }
            const subscribed = new Set(
              ['main', ...(member.channels ?? [])].map((c) => c.toLowerCase()),
            );
            for (const ch of channelMentionSet) {
              if (subscribed.has(ch)) {
                notifiedSubagents.add(member.subagentId);
                break;
              }
            }
          }
        }

        for (const member of members) {
          if (
            member.subagentId === msg.senderSubagentId ||
            member.status === 'cancelled'
          ) {
            continue;
          }
          if (
            member.waitingSinceSeq !== undefined &&
            member.waitMentionsOnly === false &&
            msg.seq > member.waitingSinceSeq
          ) {
            const subscribed = new Set(
              ['main', ...(member.channels ?? [])].map((c) => c.toLowerCase()),
            );
            if (subscribed.has(msgChannelLower)) {
              notifiedSubagents.add(member.subagentId);
            }
          }
        }
      }

      if (!notifyCoordinator && msg.sender !== 'coordinator') {
        const coordWait = this.swarmBoardService.getCoordinatorWaitState(msg.sessionId);
        if (
          coordWait &&
          !coordWait.mentionsOnly &&
          msg.seq > coordWait.waitingSinceSeq
        ) {
          const channelAllowed =
            !coordWait.channels ||
            coordWait.channels.length === 0 ||
            coordWait.channels.some((c) => c.toLowerCase() === msgChannelLower);
          if (channelAllowed) {
            notifyCoordinator = true;
          }
        }
      }

      for (const subId of notifiedSubagents) {
        this.swarmBoardService.updateMemberWaitState(msg.sessionId, subId, {
          waitingSinceSeq: undefined,
          waitMentionsOnly: undefined,
          waitReason: undefined,
        });
        this.subagentManager.deliverSwarmMessage(
          subId,
          `[SWARM_BOARD #${msg.seq} in #${msg.channel} from ${msg.sender}]\n${msg.content}`,
        );
      }

      if (notifyCoordinator) {
        this.swarmBoardService.clearCoordinatorWaitState(msg.sessionId);
        const MAX_SWARM_WAKEUP_CHARS = 600;
        const channel = msg.channel || 'main';
        const payloadText =
          msg.content.length > MAX_SWARM_WAKEUP_CHARS
            ? `${msg.content.slice(0, MAX_SWARM_WAKEUP_CHARS)}\n... (truncated; call swarm read with seqs:[${msg.seq}] for full content)`
            : msg.content;
        this.enqueueWakeupEvent(msg.sessionId, {
          id: `wakeup_swarm_${msg.id}`,
          source: 'message',
          sourceId: msg.sender,
          summary: `Swarm @coordinator mention #${msg.seq} in #${channel} from ${msg.sender}`,
          payloadText,
          timestamp: msg.timestamp,
        });
      }
    });
  }

  private bindSchedulerEvents(): void {
    this.schedulerService.on('schedule:created', (payload) => {
      this.emitEvent('schedule:created', payload);
    });
    this.schedulerService.on('schedule:cancelled', (payload) => {
      this.emitEvent('schedule:cancelled', payload);
    });
    this.schedulerService.on('schedule:triggered', (payload) => {
      this.emitEvent('schedule:triggered', payload);
      this.enqueueWakeupEvent(payload.sessionId, {
        id: `wakeup_sched_${payload.scheduleId}_${payload.iteration}_${Date.now()}`,
        source: 'schedule',
        sourceId: payload.scheduleId,
        summary: `Scheduled trigger (${payload.scheduleId}, iteration #${payload.iteration})`,
        payloadText: payload.prompt,
        timestamp: Date.now(),
      });
    });
  }

  private bindSubagentEvents(): void {
    this.subagentManager.on('subagent:spawned', (payload) => {
      this.emitEvent('subagent:spawned', payload);
      if (payload.sessionId) {
        if (this.swarmBoardService.listMembers(payload.sessionId).length > 0) {
          this.stallMonitor.rearm(payload.sessionId);
        }
        const sessionTask = this.tasksBySession.get(payload.sessionId);
        if (sessionTask) {
          sessionTask.taskState.subagents = this.subagentManager.getInstancesBySession(payload.sessionId);
        }
      }
    });
    this.subagentManager.on('subagent:status', (payload) => {
      this.emitEvent('subagent:status', payload);
      if (payload.sessionId) {
        this.swarmBoardService.updateMemberStatus(
          payload.sessionId,
          payload.subagentId,
          payload.status,
        );
        if (this.swarmBoardService.listMembers(payload.sessionId).length > 0) {
          this.stallMonitor.recordActivity(payload.sessionId);
        }
        const sessionTask = this.tasksBySession.get(payload.sessionId);
        if (sessionTask) {
          sessionTask.taskState.subagents = this.subagentManager.getInstancesBySession(payload.sessionId);
        }
      }
    });
    this.subagentManager.on('subagent:token', (payload) => {
      this.emitEvent('subagent:token', payload);
    });
    this.subagentManager.on('subagent:tool', (payload) => {
      this.emitEvent('subagent:tool', payload);
      if (payload.sessionId && this.swarmBoardService.listMembers(payload.sessionId).length > 0) {
        this.stallMonitor.recordActivity(payload.sessionId);
      }
    });
    this.subagentManager.on('subagent:quota', (payload) => {
      const now = Date.now();
      this.emitEvent('swarm:quota', {
        sessionId: payload.sessionId,
        memberName: payload.memberName,
        subagentId: payload.subagentId,
        model: payload.model,
        message: payload.message,
        timestamp: now,
      });
      this.swarmBoardService.postMessage({
        sessionId: payload.sessionId,
        sender: payload.memberName || payload.subagentId,
        senderSubagentId: payload.subagentId,
        content: `[quota] Member '${payload.memberName || payload.subagentId}' hit rate limit / quota exhaustion on model '${payload.model || 'unknown'}': ${payload.message} (@coordinator consider switching model with action="model")`,
        channel: 'main',
        kind: 'quota',
      });
    });
    this.subagentManager.on('subagent:completed', (payload) => {
      this.emitEvent('subagent:completed', payload);
      if (payload.sessionId) {
        this.swarmBoardService.updateMemberStatus(
          payload.sessionId,
          payload.subagentId,
          payload.status,
        );
        if (this.swarmBoardService.listMembers(payload.sessionId).length > 0) {
          this.stallMonitor.recordActivity(payload.sessionId);
        }
        const sessionTask = this.tasksBySession.get(payload.sessionId);
        if (sessionTask) {
          sessionTask.taskState.subagents = this.subagentManager.getInstancesBySession(payload.sessionId);
          if (payload.codeModified) {
            sessionTask.codeModified = true;
            sessionTask.hasModifiedCodeInTask = true;
            const autoTestPlugin =
              this.pluginManager.getPlugin<AutoTestRepairPlugin>('harni.auto-test-repair');
            if (autoTestPlugin) {
              autoTestPlugin.markCodeModified(this.createPluginContext(sessionTask));
            }
          }
          if (payload.structuredReport?.modifiedFiles && Array.isArray(payload.structuredReport.modifiedFiles)) {
            const expPlugin =
              this.pluginManager.getPlugin<ExperienceLearningPlugin>('harni.experience-learning');
            for (const f of payload.structuredReport.modifiedFiles) {
              if (typeof f === 'string' && f.trim()) {
                const trimmed = f.trim();
                sessionTask.modifiedFiles.add(trimmed);
                if (expPlugin) {
                  expPlugin.recordModifiedFile(this.createPluginContext(sessionTask), trimmed);
                }
                if (AutoTestRunner.isCodeFile(trimmed)) {
                  sessionTask.codeModified = true;
                  sessionTask.hasModifiedCodeInTask = true;
                  const autoTestPlugin =
                    this.pluginManager.getPlugin<AutoTestRepairPlugin>('harni.auto-test-repair');
                  if (autoTestPlugin) {
                    autoTestPlugin.markCodeModified(
                      this.createPluginContext(sessionTask),
                      trimmed,
                    );
                  }
                }
              }
            }
          }
          if (payload.tokenUsage) {
            if (!sessionTask.subagentTokenUsage) {
              sessionTask.subagentTokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
            }
            const subPrompt = payload.tokenUsage.promptTokens || 0;
            const subCompletion = payload.tokenUsage.completionTokens || 0;
            const subTotal = payload.tokenUsage.totalTokens || subPrompt + subCompletion;
            sessionTask.subagentTokenUsage.promptTokens += subPrompt;
            sessionTask.subagentTokenUsage.completionTokens += subCompletion;
            sessionTask.subagentTokenUsage.totalTokens += subTotal;
            if (payload.tokenUsage.cacheReadTokens) {
              sessionTask.subagentTokenUsage.cacheReadTokens =
                (sessionTask.subagentTokenUsage.cacheReadTokens || 0) + payload.tokenUsage.cacheReadTokens;
            }
            if (payload.tokenUsage.cacheWriteTokens) {
              sessionTask.subagentTokenUsage.cacheWriteTokens =
                (sessionTask.subagentTokenUsage.cacheWriteTokens || 0) + payload.tokenUsage.cacheWriteTokens;
            }
            const subInstance = this.subagentManager
              .getInstancesBySession(payload.sessionId)
              .find((s) => s.id === payload.subagentId);
            const subModel =
              subInstance?.model ||
              sessionTask.taskState?.model ||
              this.defaultModel ||
              '';
            const subCost = estimateTokenCostUsd({
              provider: sessionTask.taskState?.provider || this.defaultProvider,
              model: subModel,
              baseURL: sessionTask.lastProviderBaseUrl || this.baseURL,
              inputTokens: subPrompt,
              outputTokens: subCompletion,
              cacheReadTokens: payload.tokenUsage.cacheReadTokens,
              cacheWriteTokens: payload.tokenUsage.cacheWriteTokens,
              layer: 'production',
            });
            sessionTask.subagentEstimatedCostUsd = roundUsd(
              (sessionTask.subagentEstimatedCostUsd ?? 0) + subCost.costUsd,
            );
            sessionTask.subagentPricingSource = subCost.source;
            this.syncTaskState(sessionTask);
          }

          if (payload.background === true) {
            this.schedulerService.notifyWakeupEvent(payload.sessionId, payload.subagentId);
            const swarmMember = this.swarmBoardService.resolveMember(
              payload.sessionId,
              payload.subagentId,
            );
            if (swarmMember) {
              // Swarm workers communicate via Swarm Board @coordinator mentions, not raw subagent dumps
              if (payload.status === 'error') {
                this.enqueueWakeupEvent(payload.sessionId, {
                  id: `wakeup_sub_${payload.subagentId}_${Date.now()}`,
                  source: 'subagent',
                  sourceId: payload.subagentId,
                  summary: `Swarm worker @${swarmMember.name} failed`,
                  payloadText: payload.error || 'Worker terminated with error',
                  timestamp: Date.now(),
                });
              }
            } else {
              const roleLabel = payload.role ? `${payload.role} (${payload.subagentId})` : payload.subagentId;
              const statusText = payload.status === 'completed' ? 'completed' : payload.status;
              const body =
                payload.status === 'completed'
                  ? payload.result
                  : payload.error || payload.result || `Subagent ${statusText}`;
              this.enqueueWakeupEvent(payload.sessionId, {
                id: `wakeup_sub_${payload.subagentId}_${Date.now()}`,
                source: 'subagent',
                sourceId: payload.subagentId,
                summary: `Background subagent ${roleLabel} ${statusText}`,
                payloadText: body,
                timestamp: Date.now(),
              });
            }
          }
        }
      }
    });
  }

  public getTaskState(sessionId?: string): TaskState | null {
    if (sessionId) {
      const task = this.tasksBySession.get(sessionId);
      if (!task) return null;
      task.taskState.subagents = this.subagentManager.getInstancesBySession(task.sessionId);
      return { ...task.taskState };
    }
    const lastSession = this.tasksBySession.get(this.lastActiveSessionId);
    if (lastSession) {
      lastSession.taskState.subagents = this.subagentManager.getInstancesBySession(lastSession.sessionId);
      return { ...lastSession.taskState };
    }
    const first = this.tasksBySession.values().next().value;
    if (first) {
      first.taskState.subagents = this.subagentManager.getInstancesBySession(first.sessionId);
      return { ...first.taskState };
    }
    return null;
  }

  public getToolRegistry(): ToolRegistry {
    return this.toolRegistry;
  }

  public getSkillRegistry(): SkillRegistry {
    return this.skillRegistry;
  }

  /**
   * Initialize MCP servers (spawn + handshake + tool discovery).
   * Safe to call repeatedly; only connects when MCP is enabled and configured.
   */
  public async initializeMcp(): Promise<McpManagerConnectResult> {
    if (!this.mcpEnabled || !this.mcpServers || Object.keys(this.mcpServers).length === 0) {
      await this.mcpManager.disconnectAll();
      return { connected: [], failed: [] };
    }
    return await this.mcpManager.connectAll(this.mcpServers, this.workspaceRoot);
  }

  /**
   * Hot-reload MCP server configuration (used when settings change at runtime).
   */
  public async updateMcpServers(update: {
    mcpEnabled?: boolean;
    mcpServers?: Record<string, McpServerConfig>;
    workspaceRoot?: string;
  }): Promise<McpManagerConnectResult> {
    if (update.mcpEnabled !== undefined) this.mcpEnabled = update.mcpEnabled;
    if (update.mcpServers) this.mcpServers = update.mcpServers;
    if (update.workspaceRoot) this.workspaceRoot = update.workspaceRoot;

    if (!this.mcpEnabled) {
      await this.mcpManager.disconnectAll();
      return { connected: [], failed: [] };
    }
    if (!this.mcpServers || Object.keys(this.mcpServers).length === 0) {
      await this.mcpManager.disconnectAll();
      return { connected: [], failed: [] };
    }
    return await this.mcpManager.connectAll(this.mcpServers, this.workspaceRoot);
  }

  /** Access to the MCP server manager (status, definitions, etc.). */
  public getMcpManager(): McpServerManager {
    return this.mcpManager;
  }

  /** Inspect outcome telemetry (usage, cost, status, budget/timeout flags) for a session run. */
  public getSessionRunOutcome(sessionId: string): {
    status: AgentStatus;
    tokenUsage: TokenUsage;
    estimatedCostUsd: number;
    productionMeasured: boolean;
    productionPricingSource?: import('@harni/types').CostPricingSource;
    productionProvider: string;
    productionModel: string;
    decisionUsage?: import('@harni/types').AutomationDecisionUsageSnapshot;
    lastAssistantText?: string;
    budgetExceeded: boolean;
    budgetExceededReason?: string;
    timedOut: boolean;
    modifiedFiles: string[];
  } | null {
    const sessionTask = this.tasksBySession.get(sessionId);
    if (!sessionTask) return null;
    const messages = sessionTask.contextManager.getMessages();
    const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
    const contextUsage = sessionTask.contextManager.getTokenUsage();
    const mainUsage = sessionTask.mainUsageReported
      ? (sessionTask.mainReportedUsage ?? contextUsage)
      : contextUsage;
    const subUsage = sessionTask.subagentTokenUsage;
    const tokenUsage: TokenUsage = {
      promptTokens: Math.max(0, (mainUsage.promptTokens ?? 0) + (subUsage.promptTokens ?? 0)),
      completionTokens: Math.max(0, (mainUsage.completionTokens ?? 0) + (subUsage.completionTokens ?? 0)),
      totalTokens: Math.max(
        0,
        (mainUsage.totalTokens ?? 0) + (subUsage.totalTokens ?? 0),
      ),
    };
    const estimatedCostUsd = roundUsd(
      (sessionTask.mainEstimatedCostUsd ?? 0) + (sessionTask.subagentEstimatedCostUsd ?? 0),
    );
    const dec = sessionTask.decisionUsage;
    const decisionUsage: import('@harni/types').AutomationDecisionUsageSnapshot | undefined = dec
      ? {
          ...(dec.provider ? { provider: dec.provider } : {}),
          ...(dec.model ? { model: dec.model } : {}),
          totalCalls: Math.max(0, dec.totalCalls || 0),
          usageReportedCalls: Math.max(0, dec.usageReportedCalls || 0),
          inputTokens: Math.max(0, dec.inputTokens || 0),
          outputTokens: Math.max(0, dec.outputTokens || 0),
          totalTokens: Math.max(0, dec.totalTokens || 0),
          estimatedCostUsd: roundUsd(dec.estimatedCostUsd || 0),
          ...(dec.pricingSource ? { pricingSource: dec.pricingSource } : {}),
        }
      : undefined;
    return {
      status: sessionTask.taskState.status,
      tokenUsage,
      estimatedCostUsd,
      productionMeasured: Boolean(sessionTask.mainUsageReported),
      ...(sessionTask.mainPricingSource ? { productionPricingSource: sessionTask.mainPricingSource } : {}),
      productionProvider: sessionTask.taskState.provider,
      productionModel: sessionTask.taskState.model,
      ...(decisionUsage ? { decisionUsage } : {}),
      ...(lastAssistant?.content ? { lastAssistantText: lastAssistant.content } : {}),
      budgetExceeded: Boolean(sessionTask.budgetExceeded),
      ...(sessionTask.budgetExceededReason
        ? { budgetExceededReason: sessionTask.budgetExceededReason }
        : {}),
      timedOut: Boolean(sessionTask.timedOut),
      modifiedFiles: Array.from(sessionTask.modifiedFiles),
    };
  }

  /** Release engine resources: cancel tasks and shut down MCP child processes. */
  public async dispose(): Promise<void> {
    this.cancelTask();
    this.compactionFlusher?.clearSession();
    this.schedulerService.dispose();
    this.stallMonitor.dispose();
    this.swarmBoardService.dispose();
    await this.pluginManager.runDispose();
    await this.mcpManager.disconnectAll();
    await AGY_ACP_SESSION_POOL.shutdown();
    await HARNI_ACP_MCP_BRIDGE.close();
  }

  /**
   * Reset conversation session and context
   */
  public resetSession(sessionId?: string): void {
    void this.pluginManager.runSessionReset(sessionId);
    this.subagentManager.clearSessionSubagents(sessionId);
    if (sessionId) {
      this.compactionFlusher?.clearSession(sessionId);
      HARNI_ACP_MCP_BRIDGE.unregisterBySessionId(sessionId);
      void AGY_ACP_SESSION_POOL.evictBySessionId(sessionId);
      this.cancelTask(sessionId);
      this.schedulerService.cancelSessionSchedules(sessionId, true);
      this.stallMonitor.clearSession(sessionId);
      this.swarmBoardService.clearSession(sessionId);
      this.subagentApprovalQueues.delete(sessionId);
      const sessionTask = this.tasksBySession.get(sessionId);
      if (sessionTask) {
        this.resetSessionUsageCounters(sessionTask);
        sessionTask.wakeupQueue = [];
        sessionTask.contextManager.clear();
        sessionTask.taskState.subagents = [];
        this.tasksBySession.delete(sessionId);
      }
      try {
        this.usageTrackingService.deleteSessionUsage(sessionId);
      } catch (err) {
        console.warn('[Engine] Failed to delete persisted session usage:', err);
      }
    } else {
      this.compactionFlusher?.clearSession();
      void HARNI_ACP_MCP_BRIDGE.close();
      void AGY_ACP_SESSION_POOL.shutdown();
      this.cancelTask();
      this.schedulerService.cancelAllSchedules(true);
      this.stallMonitor.clearAll();
      this.swarmBoardService.clearSession();
      this.subagentApprovalQueues.clear();
      for (const sessionTask of this.tasksBySession.values()) {
        this.resetSessionUsageCounters(sessionTask);
        sessionTask.wakeupQueue = [];
        sessionTask.contextManager.clear();
        sessionTask.taskState.subagents = [];
      }
      this.tasksBySession.clear();
    }
  }

  /**
   * Manually compact a session's context messages and flush pruned history to memory if enabled.
   */
  public compactSession(
    sessionId: string,
    history?: ChatMessage[],
  ): {
    beforeCount: number;
    afterCount: number;
    beforeTokens: number;
    afterTokens: number;
    prunedCount: number;
  } {
    let sessionTask = this.tasksBySession.get(sessionId);
    if (!sessionTask) {
      sessionTask = {
        sessionId,
        workspaceRoot: this.workspaceRoot,
        mainWorkspaceRoot: this.workspaceRoot,
        contextManager: new ContextManager(),
        abortController: null,
        runId: 0,
        activeLoopPromise: null,
        pendingApproval: null,
        pendingQuestion: null,
        codeModified: false,
        hasModifiedCodeInTask: false,
        autoTestRetries: 0,
        subagentsEnabled: this.subagentsEnabled,
        strictOrchestration: this.strictOrchestration,
        subagentTokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        successfulActions: [],
        encounteredErrors: [],
        modifiedFiles: new Set<string>(),
        testFailureDiffs: [],
        pluginStates: new Map<string, unknown>(),
        wakeupQueue: [],
        isLoopRunning: false,
        autoTestConfig: {
          enabled: this.autoTestEnabled,
          testCommand: this.defaultTestCommand,
          maxRetries: this.maxTestRetries,
        },
        taskState: {
          id: `task_${Date.now()}`,
          sessionId,
          status: 'idle',
          prompt: '',
          currentTurn: 0,
          maxTurns: 100,
          mode: 'code',
          provider: this.defaultProvider,
          model: this.defaultModel || '',
          messages: [],
          tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          subagents: this.subagentManager.getInstancesBySession(sessionId),
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      };
      this.tasksBySession.set(sessionId, sessionTask);
    }

    if (sessionTask.isLoopRunning) {
      const currentCount = sessionTask.contextManager.getMessages().length;
      const currentTokens = sessionTask.contextManager.estimateTokens();
      return {
        beforeCount: currentCount,
        afterCount: currentCount,
        beforeTokens: currentTokens,
        afterTokens: currentTokens,
        prunedCount: 0,
      };
    }

    this.bindCompactionFlusher(sessionTask);

    if (sessionTask.contextManager.getMessages().length === 0 && history && history.length > 0) {
      sessionTask.contextManager.setMessages(history);
    }

    const stats = sessionTask.contextManager.forceCompact();
    this.syncTaskState(sessionTask);
    return stats;
  }

  /**
   * Start or resume an Agent task with user prompt (supports multi-turn conversation)
   */
  public async startTask(
    prompt: string,
    options: {
      sessionId?: string;
      mode?: AgentMode;
      locale?: AppLocale;
      provider?: LLMProviderType;
      model?: string;
      apiKey?: string;
      baseURL?: string;
      autoApprove?: boolean;
      thinkingDepth?: import('@harni/types').ThinkingDepth;
      resetContext?: boolean;
      contextFiles?: string[];
      attachments?: FileAttachment[];
      customProvider?: BaseLLMProvider;
      workspaceRoot?: string;
      history?: ChatMessage[];
      anthropicOAuth?: boolean;
      openaiOAuth?: boolean;
      openaiAccountId?: string;
      maxTurns?: number;
      autoTest?: boolean;
      testCommand?: string;
      maxTestRetries?: number;
      enableWorktree?: boolean;
      worktreeTimeoutMs?: number;
      enableCheckpoint?: boolean;
      subagentsEnabled?: boolean;
      modelTierMap?: Partial<Record<SubagentModelTier, string>>;
      strictOrchestration?: boolean;
      writablePaths?: string[];
      readonlyPaths?: string[];
      osSandboxConfig?: Partial<OsSandboxConfig>;
      verbatimPrompt?: boolean;
      secretGuard?: SecretGuard;
      unattendedGuard?: UnattendedToolGuard;
      budgetLimit?: { maxTokensPerRun?: number; maxCostUsdPerRun?: number };
      maxRuntimeMs?: number;
      /** @deprecated Antigravity now runs exclusively in ACP mode; ignored. */
  antigravityMode?: AntigravityExecutionMode;
      contextWindow?: number;
    } = {},
  ): Promise<void> {
    const sessionId = options.sessionId || 'default';
    this.lastActiveSessionId = sessionId;

    let sessionTask = this.tasksBySession.get(sessionId);
    const providerType = options.provider ?? (sessionTask?.taskState.provider || this.defaultProvider);
    const effectiveBaseUrl = options.baseURL || this.baseURL;

    if (this.localOnlyMode && !options.customProvider) {
      assertLocalOnlyAllowed({
        localOnlyMode: true,
        provider: providerType,
        baseURL: effectiveBaseUrl,
        purpose: 'primary task',
      });
    }

    const sessionWorkspaceRoot = options.workspaceRoot
      ? path.resolve(options.workspaceRoot)
      : (sessionTask?.mainWorkspaceRoot || sessionTask?.workspaceRoot || this.workspaceRoot);

    // If this session is already running an active task, abort previous task in this same session
    if (
      sessionTask &&
      sessionTask.taskState.status !== 'idle' &&
      sessionTask.taskState.status !== 'completed' &&
      sessionTask.taskState.status !== 'error' &&
      sessionTask.taskState.status !== 'cancelled'
    ) {
      sessionTask.abortController?.abort();
      if (sessionTask.pendingApproval) {
        sessionTask.pendingApproval.resolve(false, 'Superseded by new prompt');
        sessionTask.pendingApproval = null;
      }
      if (sessionTask.pendingQuestion) {
        sessionTask.pendingQuestion.resolve({ answers: [], customInput: 'Superseded by new prompt' });
        sessionTask.pendingQuestion = null;
      }
    }

    if (!options.unattendedGuard && options.autoApprove !== undefined) {
      this.autoApprove = options.autoApprove;
      this.subagentManager.setAutoApprove(this.autoApprove);
    }

    const mode = normalizeAgentMode(options.mode ?? sessionTask?.taskState.mode);
    const model = options.model ?? (sessionTask?.taskState.model || this.defaultModel || '');
    const effectiveApiKey = options.apiKey || this.apiKey;
    const effectiveMaxTurns = options.maxTurns ?? 100;
    const effectiveAutoTest = options.autoTest !== undefined ? options.autoTest : this.autoTestEnabled;
    const effectiveTestCommand = options.testCommand ?? this.defaultTestCommand;
    const effectiveMaxTestRetries = options.maxTestRetries ?? this.maxTestRetries;
    const effectiveSubagents =
      options.subagentsEnabled !== undefined
        ? options.subagentsEnabled
        : this.subagentsEnabled;
    const effectiveStrictOrchestration =
      options.strictOrchestration !== undefined
        ? options.strictOrchestration
        : this.strictOrchestration;
    const hasExplicitFileScope =
      options.writablePaths !== undefined || options.readonlyPaths !== undefined;
    const explicitFileScopePolicy = hasExplicitFileScope
      ? mergeFileScopePolicies({
          writablePaths: options.writablePaths,
          readonlyPaths: options.readonlyPaths,
        })
      : undefined;

    const abortController = new AbortController();
    const taskId = sessionTask ? sessionTask.taskState.id : `task_${Date.now()}`;

    if (!sessionTask) {
      sessionTask = {
        sessionId,
        workspaceRoot: sessionWorkspaceRoot,
        mainWorkspaceRoot: sessionWorkspaceRoot,
        contextManager: new ContextManager(),
        abortController,
        runId: 0,
        activeLoopPromise: null,
        pendingApproval: null,
        pendingQuestion: null,
        codeModified: false,
        hasModifiedCodeInTask: false,
        autoTestRetries: 0,
        checkpointId: undefined,
        isWorktree: false,
        worktreeBranch: undefined,
        subagentsEnabled: effectiveSubagents,
        strictOrchestration: effectiveStrictOrchestration,
        locale: options.locale ?? this.defaultLocale,
        modelTierMap: options.modelTierMap,
        anthropicOAuth: options.anthropicOAuth,
        openaiOAuth: options.openaiOAuth,
        openaiAccountId: options.openaiAccountId,
        subagentTokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        mainReportedUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        mainUsageReported: false,
        mainTurnsCompleted: 0,
        mainEstimatedCostUsd: 0,
        subagentEstimatedCostUsd: 0,
        decisionUsage: createEmptyDecisionLayerUsage(),
        cachedExperiences: undefined,
        successfulActions: [],
        encounteredErrors: [],
        modifiedFiles: new Set<string>(),
        testFailureDiffs: [],
        experienceSaved: false,
        pluginStates: new Map<string, unknown>(),
        wakeupQueue: [],
        isLoopRunning: false,
        usingCustomProvider: Boolean(options.customProvider),
        fileScopePolicy: explicitFileScopePolicy,
        baselineChangedFiles: undefined,
        verbatimPrompt: options.verbatimPrompt,
        secretGuard: options.secretGuard,
        unattendedGuard: options.unattendedGuard,
        budgetLimit: options.budgetLimit,
        maxRuntimeMs: options.maxRuntimeMs,
        budgetExceeded: false,
        budgetExceededReason: undefined,
        timedOut: false,
        osSandboxConfig: options.osSandboxConfig
          ? normalizeOsSandboxConfig({
              ...this.osSandboxConfig,
              ...options.osSandboxConfig,
            })
          : undefined,
        autoTestConfig: {
          enabled: effectiveAutoTest,
          testCommand: effectiveTestCommand,
          maxRetries: effectiveMaxTestRetries,
        },
        taskState: {
          id: taskId,
          sessionId,
          status: 'thinking',
          prompt,
          currentTurn: 0,
          maxTurns: effectiveMaxTurns,
          mode,
          provider: providerType,
          model,
          checkpointId: undefined,
          isWorktree: false,
          worktreeBranch: undefined,
          worktreePath: undefined,
          messages: [],
          tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          subagents: this.subagentManager.getInstancesBySession(sessionId),
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      };
      if (!options.resetContext) {
        this.hydrateSessionUsageCounters(sessionTask, sessionId);
      }
      this.tasksBySession.set(sessionId, sessionTask);
    } else {
      const rootChanged =
        options.workspaceRoot !== undefined &&
        path.resolve(options.workspaceRoot) !== sessionTask.mainWorkspaceRoot;
      if (rootChanged || !sessionTask.isWorktree) {
        sessionTask.workspaceRoot = sessionWorkspaceRoot;
      }
      if (rootChanged) {
        sessionTask.isWorktree = false;
        sessionTask.worktreeBranch = undefined;
        sessionTask.checkpointId = undefined;
      }
      sessionTask.mainWorkspaceRoot = sessionWorkspaceRoot;
      sessionTask.abortController = abortController;
      sessionTask.pendingApproval = null;
      sessionTask.pendingQuestion = null;
      sessionTask.isLoopRunning = false;
      sessionTask.codeModified = false;
      sessionTask.hasModifiedCodeInTask = false;
      sessionTask.autoTestRetries = 0;
      sessionTask.successfulActions = [];
      sessionTask.encounteredErrors = [];
      sessionTask.modifiedFiles = new Set<string>();
      sessionTask.testFailureDiffs = [];
      sessionTask.cachedExperiences = undefined;
      sessionTask.experienceSaved = false;
      sessionTask.subagentsEnabled = effectiveSubagents;
      sessionTask.strictOrchestration = effectiveStrictOrchestration;
      if (options.locale !== undefined) {
        sessionTask.locale = options.locale;
      } else if (sessionTask.locale === undefined) {
        sessionTask.locale = this.defaultLocale;
      }
      sessionTask.modelTierMap = options.modelTierMap;
      sessionTask.anthropicOAuth = options.anthropicOAuth;
      sessionTask.openaiOAuth = options.openaiOAuth;
      sessionTask.openaiAccountId = options.openaiAccountId;
      sessionTask.usingCustomProvider = Boolean(options.customProvider);
      if (options.osSandboxConfig) {
        sessionTask.osSandboxConfig = normalizeOsSandboxConfig({
          ...this.osSandboxConfig,
          ...options.osSandboxConfig,
        });
      }
      if (hasExplicitFileScope) {
        sessionTask.fileScopePolicy = explicitFileScopePolicy;
      } else if (options.resetContext) {
        sessionTask.fileScopePolicy = undefined;
      }
      sessionTask.baselineChangedFiles = undefined;
      sessionTask.verbatimPrompt = options.verbatimPrompt;
      sessionTask.secretGuard = options.secretGuard;
      sessionTask.unattendedGuard = options.unattendedGuard;
      sessionTask.budgetLimit = options.budgetLimit;
      sessionTask.maxRuntimeMs = options.maxRuntimeMs;
      sessionTask.budgetExceeded = false;
      sessionTask.budgetExceededReason = undefined;
      sessionTask.timedOut = false;
      sessionTask.pluginStates = new Map<string, unknown>();
      sessionTask.autoTestConfig = {
        enabled: effectiveAutoTest,
        testCommand: effectiveTestCommand,
        maxRetries: effectiveMaxTestRetries,
      };
    }

    const currentRunId = ++sessionTask.runId;
    this.bindCompactionFlusher(sessionTask);

    if (options.contextWindow && options.contextWindow > 0) {
      sessionTask.contextManager.setMaxContextTokens(options.contextWindow);
    }

    if (options.resetContext) {
      await this.pluginManager.runSessionReset(sessionId);
      if (sessionTask.runId !== currentRunId) {
        return;
      }
    }

    if (options.history && options.history.length > 0) {
      sessionTask.contextManager.setMessages(options.history);
      sessionTask.taskState = {
        id: taskId,
        sessionId,
        status: 'thinking',
        prompt,
        currentTurn: 0,
        maxTurns: effectiveMaxTurns,
        mode,
        provider: providerType,
        model,
        checkpointId: sessionTask.checkpointId,
        isWorktree: sessionTask.isWorktree,
        worktreeBranch: sessionTask.worktreeBranch,
        worktreePath: sessionTask.isWorktree ? sessionTask.workspaceRoot : undefined,
        messages: sessionTask.contextManager.getMessages(),
        tokenUsage: sessionTask.contextManager.getTokenUsage(),
        subagents: this.subagentManager.getInstancesBySession(sessionId),
        createdAt: sessionTask.taskState.createdAt || Date.now(),
        updatedAt: Date.now(),
      };
    } else if (options.resetContext) {
      sessionTask.contextManager.clear();
      this.resetSessionUsageCounters(sessionTask);
      this.subagentManager.clearSessionSubagents(sessionId);
      sessionTask.taskState = {
        id: taskId,
        sessionId,
        status: 'thinking',
        prompt,
        currentTurn: 0,
        maxTurns: effectiveMaxTurns,
        mode,
        provider: providerType,
        model,
        checkpointId: sessionTask.checkpointId,
        isWorktree: sessionTask.isWorktree,
        worktreeBranch: sessionTask.worktreeBranch,
        worktreePath: sessionTask.isWorktree ? sessionTask.workspaceRoot : undefined,
        messages: [],
        tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        subagents: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
    } else {
      // Continue existing multi-turn conversation
      sessionTask.taskState.status = 'thinking';
      sessionTask.taskState.currentTurn = 0;
      sessionTask.taskState.maxTurns = effectiveMaxTurns;
      sessionTask.taskState.prompt = prompt;
      sessionTask.taskState.mode = mode;
      sessionTask.taskState.provider = providerType;
      sessionTask.taskState.model = model;
      sessionTask.taskState.checkpointId = sessionTask.checkpointId;
      sessionTask.taskState.isWorktree = sessionTask.isWorktree;
      sessionTask.taskState.worktreeBranch = sessionTask.worktreeBranch;
      sessionTask.taskState.worktreePath = sessionTask.isWorktree ? sessionTask.workspaceRoot : undefined;
      sessionTask.taskState.updatedAt = Date.now();
    }

    const pluginCtx = this.createPluginContext(sessionTask, abortController.signal);
    const promptSubmitResult = options.verbatimPrompt
      ? { action: 'allow' as const, prompt, additionalContext: [] as string[] }
      : await this.pluginManager.runUserPromptSubmit(pluginCtx, {
          prompt,
          contextFiles: options.contextFiles,
          attachmentNames: options.attachments?.map((a) => a.name),
        });
    if (sessionTask.runId !== currentRunId) {
      return;
    }

    if (promptSubmitResult.action === 'block') {
      const blockReason =
        promptSubmitResult.reason || 'Prompt submission was blocked by a UserPromptSubmit hook.';
      sessionTask.contextManager.addMessage({
        id: `msg_user_${Date.now()}`,
        role: 'user',
        content: prompt,
        attachments: options.attachments,
        timestamp: Date.now(),
      });
      sessionTask.contextManager.addMessage({
        id: `msg_hook_block_${Date.now()}`,
        role: 'assistant',
        content: `⛔ **Prompt blocked by UserPromptSubmit hook**:\n\n${blockReason}`,
        timestamp: Date.now(),
      });
      this.setStatus(sessionTask, 'error');
      this.syncTaskState(sessionTask);
      this.emitEvent('error', {
        code: 'HOOK_BLOCKED',
        message: blockReason,
        sessionId,
        taskId: sessionTask.taskState.id,
      });
      return;
    }

    const effectivePrompt = promptSubmitResult.prompt ?? prompt;
    sessionTask.taskState.prompt = effectivePrompt;

    await this.pluginManager.runTaskStart(pluginCtx, {
      ...options,
      prompt: effectivePrompt,
      enableWorktree: options.enableWorktree,
      enableCheckpoint: options.enableCheckpoint,
      worktreeTimeoutMs: options.worktreeTimeoutMs,
    });
    if (sessionTask.runId !== currentRunId) {
      return;
    }

    if (sessionTask.taskState.checkpointId !== undefined) {
      sessionTask.checkpointId = sessionTask.taskState.checkpointId;
    }
    if (sessionTask.taskState.isWorktree !== undefined) {
      sessionTask.isWorktree = sessionTask.taskState.isWorktree;
    }
    if (sessionTask.taskState.worktreeBranch !== undefined) {
      sessionTask.worktreeBranch = sessionTask.taskState.worktreeBranch;
    }
    if (sessionTask.taskState.worktreePath !== undefined && sessionTask.isWorktree) {
      sessionTask.workspaceRoot = path.resolve(sessionTask.taskState.worktreePath);
    } else if (sessionTask.isWorktree) {
      sessionTask.taskState.worktreePath = sessionTask.workspaceRoot;
    }
    sessionTask.taskState.checkpointId = sessionTask.checkpointId;
    sessionTask.taskState.isWorktree = sessionTask.isWorktree;
    sessionTask.taskState.worktreeBranch = sessionTask.worktreeBranch;

    if (hasActiveFileScope(sessionTask.fileScopePolicy)) {
      try {
        sessionTask.baselineChangedFiles = await captureBaselineChangedFiles(
          sessionTask.workspaceRoot,
          this.gitCheckpointService,
        );
      } catch {
        sessionTask.baselineChangedFiles = new Set<string>();
      }
    }

    // 1. Append User Message to Context (strictly verbatim when verbatimPrompt is enabled)
    let userMessageContent = options.verbatimPrompt ? prompt : effectivePrompt;
    if (!options.verbatimPrompt && promptSubmitResult.additionalContext && promptSubmitResult.additionalContext.length > 0) {
      userMessageContent += `\n\n[Hook Context: UserPromptSubmit]\n${promptSubmitResult.additionalContext.join('\n\n')}`;
    }
    if (!options.verbatimPrompt && options.contextFiles && options.contextFiles.length > 0) {
      userMessageContent += `\n\n[Referenced files: ${options.contextFiles.join(', ')}]`;
    }
    if (!options.verbatimPrompt && options.attachments && options.attachments.length > 0) {
      for (const att of options.attachments) {
        if (att.content) {
          userMessageContent += `\n\n[Attached file: ${att.name}]\n\`\`\`\n${att.content}\n\`\`\``;
        } else if (att.type.startsWith('image/')) {
          userMessageContent += `\n\n[Attached image: ${att.name}]`;
        } else {
          userMessageContent += `\n\n[Attached file: ${att.name} (${att.size} bytes)]`;
        }
      }
    }

    const userMessage: ChatMessage = {
      id: `msg_user_${Date.now()}`,
      role: 'user',
      content: userMessageContent,
      attachments: options.attachments,
      timestamp: Date.now(),
    };

    sessionTask.contextManager.addMessage(userMessage);
    this.syncTaskState(sessionTask);
    this.emitEvent('task:status', { status: 'thinking', taskId, sessionId });

    // 2. Setup Provider
    let provider: BaseLLMProvider;
    if (options.customProvider) {
      provider = options.customProvider;
    } else {
      const enforceReadOnlyNativeTools =
        sessionTask.taskState.mode === 'ask' ||
        (sessionTask.strictOrchestration && sessionTask.subagentsEnabled);
      provider = ProviderFactory.create(providerType, {
        apiKey: effectiveApiKey,
        baseURL: effectiveBaseUrl,
        model: model || undefined,
        thinkingDepth: options.thinkingDepth,
        autoApprove: enforceReadOnlyNativeTools ? false : this.autoApprove,
        anthropicOAuth: options.anthropicOAuth,
        openaiOAuth: options.openaiOAuth,
        openaiAccountId: options.openaiAccountId,
        localOnlyMode: this.localOnlyMode,
        workspaceRoot: sessionTask.workspaceRoot,
        sessionId: sessionTask.sessionId,
        executeAcpTool: async (name, args, meta) => {
          const activeTask = this.tasksBySession.get(sessionId) ?? sessionTask;
          const activeProvider = activeTask.lastProvider ?? provider;
          const taskSignal = activeTask.abortController?.signal;
          const mergedController = new AbortController();
          const onTaskAbort = () => mergedController.abort();
          const onMetaAbort = () => mergedController.abort();

          if (
            activeTask.taskState.status === 'cancelled' ||
            taskSignal?.aborted ||
            meta.signal?.aborted
          ) {
            mergedController.abort();
          } else {
            taskSignal?.addEventListener('abort', onTaskAbort, { once: true });
            meta.signal?.addEventListener('abort', onMetaAbort, { once: true });
          }

          try {
            const normalized = normalizeToolCall(name, args);
            const toolCall: ToolCall = {
              id: meta.toolCallId,
              name: normalized.name,
              arguments: normalized.arguments,
            };
            const activePluginCtx = this.createPluginContext(
              activeTask,
              mergedController.signal,
              activeProvider,
            );
            return await this.executeAcpBridgedToolCall(
              activeTask,
              activeProvider,
              activePluginCtx,
              toolCall,
              mergedController.signal,
            );
          } finally {
            taskSignal?.removeEventListener('abort', onTaskAbort);
            meta.signal?.removeEventListener('abort', onMetaAbort);
          }
        },
        requestApproval: async (req) => {
          if (enforceReadOnlyNativeTools && isMutatingNativeTool(req.name)) {
            const reason =
              sessionTask.taskState.mode === 'ask'
                ? `Tool '${req.name}' is disabled in 'ask' mode (read-only). Switch to 'code' mode to modify files or run commands.`
                : `Tool '${req.name}' is disabled for the primary coordinator in strict orchestration mode. Delegate this work via invoke_subagent.`;
            return { approved: false, feedback: reason };
          }
          if (this.autoApprove) {
            return { approved: true };
          }
          const approvalSignal = sessionTask.abortController?.signal ?? abortController.signal;
          if (approvalSignal.aborted) {
            return { approved: false, feedback: 'Task cancelled by user' };
          }
          this.setStatus(sessionTask, 'waiting_approval');
          const toolCallRequest: ToolCallRequest = {
            id: req.toolCallId,
            name: req.name,
            arguments: req.arguments,
            requiresApproval: true,
          };
          this.emitEvent('tool:request', { ...toolCallRequest, sessionId, taskId: sessionTask.taskState.id });
          const res = await new Promise<{ approved: boolean; feedback?: string }>((resolve) => {
            let settled = false;
            const finish = (result: { approved: boolean; feedback?: string }) => {
              if (settled) return;
              settled = true;
              approvalSignal.removeEventListener('abort', onAbort);
              if (sessionTask.pendingApproval?.toolCallId === req.toolCallId) {
                sessionTask.pendingApproval = null;
              }
              resolve(result);
            };
            const onAbort = () => {
              finish({ approved: false, feedback: 'Task cancelled by user' });
            };
            if (approvalSignal.aborted) {
              onAbort();
              return;
            }
            approvalSignal.addEventListener('abort', onAbort, { once: true });
            sessionTask.pendingApproval = {
              toolCallId: req.toolCallId,
              resolve: (approved, feedback) => finish({ approved, feedback }),
            };
          });
          if (!res.approved) {
            this.recordApprovalRejectionFeedback(
              sessionTask,
              req.name,
              req.arguments,
              res.feedback,
              approvalSignal,
              sessionTask.lastProvider,
            );
          }
          return res;
        },
      });
    }

    // 3. Main Agent Loop (with optional maxRuntimeMs enforcement)
    sessionTask.lastProvider = provider;
    const runtimeTimer =
      options.maxRuntimeMs !== undefined && options.maxRuntimeMs > 0
        ? setTimeout(() => {
            if (sessionTask.runId === currentRunId && !abortController.signal.aborted) {
              sessionTask.timedOut = true;
              abortController.abort();
            }
          }, options.maxRuntimeMs)
        : undefined;
    runtimeTimer?.unref?.();
    try {
      await this.executeSessionLoop(sessionTask, provider, abortController, pluginCtx, currentRunId);
    } finally {
      if (runtimeTimer) {
        clearTimeout(runtimeTimer);
      }
    }
  }

  /**
   * Core Agent Multi-turn execution loop
   */
  private async runLoop(
    sessionTask: SessionTask,
    provider: BaseLLMProvider,
    abortController: AbortController,
    runId: number,
  ): Promise<void> {
    const { sessionId } = sessionTask;
    const isSupersededOrAborted = () =>
      abortController.signal.aborted || sessionTask.runId !== runId;
    const pluginCtx = this.createPluginContext(
      sessionTask,
      abortController.signal,
      provider,
    );
    let acpIncompleteContinues = 0;

    while (
      sessionTask.taskState.currentTurn < sessionTask.taskState.maxTurns &&
      !isSupersededOrAborted()
    ) {
      this.drainWakeupQueue(sessionTask);
      sessionTask.taskState.currentTurn++;
      this.setStatus(sessionTask, 'thinking');

      // 1. Resolve tools through plugins
      const mcpDefinitions = this.mcpManager.getToolDefinitions();
      const defaultDefinitions = this.toolRegistry.getDefinitions();
      let allDefinitions = [...defaultDefinitions, ...mcpDefinitions];
      allDefinitions = await this.pluginManager.runResolveTools(pluginCtx, allDefinitions);
      if (isSupersededOrAborted()) return;

      // 2. Plugin prompt sections (driven by RulesAndSkillsPlugin, ExperienceLearningPlugin, etc.)
      const pluginSections = await this.pluginManager.runBuildSystemPrompt(pluginCtx);
      if (isSupersededOrAborted()) return;

      const effectivePluginSections: SystemPromptSection[] = [...pluginSections];
      if (
        hasActiveFileScope(sessionTask.fileScopePolicy) &&
        !effectivePluginSections.some((s) => s.id === 'harni.file-scope')
      ) {
        effectivePluginSections.push({
          id: 'harni.file-scope',
          title: 'File Scope Restrictions',
          content: formatFileScopePromptSection(sessionTask.fileScopePolicy!),
          order: 35,
        });
      }

      // 3. Build system prompt
      const effectiveSandboxConfig =
        sessionTask.osSandboxConfig ?? this.getOsSandboxConfig();
      const systemPrompt = SystemPromptBuilder.build({
        workspaceRoot: sessionTask.workspaceRoot,
        osSandboxNote: formatOsSandboxPromptNote(effectiveSandboxConfig),
        mode: sessionTask.taskState.mode,
        locale: sessionTask.locale,
        customInstructions: this.customInstructions,
        tools: allDefinitions,
        pluginSections: effectivePluginSections,
        strictOrchestration: sessionTask.strictOrchestration && sessionTask.subagentsEnabled,
      });

      // 6. Call LLM with streaming
      sessionTask.lastProviderBaseUrl = provider.getBaseURL() || this.baseURL;
      let turnUsage: Partial<TokenUsage> | undefined;
      const result = await provider.streamCompletion(
        sessionTask.contextManager.getMessages(),
        systemPrompt,
        allDefinitions,
        (chunk) => {
          if (isSupersededOrAborted()) return;
          if (chunk.type === 'usage' && chunk.usage) {
            turnUsage = chunk.usage;
          } else if (chunk.type === 'token') {
            this.emitEvent('chat:token', { text: chunk.content, sessionId, taskId: sessionTask.taskState.id });
          } else if (chunk.type === 'thinking') {
            this.emitEvent('chat:thinking', { thought: chunk.thought, sessionId, taskId: sessionTask.taskState.id });
          } else if (chunk.type === 'acp_tool' && chunk.name === 'invoke_subagent') {
            const rawArgs = chunk.arguments || {};
            const subList = Array.isArray(rawArgs.subagents) ? rawArgs.subagents : [rawArgs];
            const firstSub =
              subList[0] && typeof subList[0] === 'object' && !Array.isArray(subList[0])
                ? (subList[0] as Record<string, unknown>)
                : {};
            const rawTypeName =
              firstSub.typeName ??
              firstSub.TypeName ??
              firstSub.type ??
              rawArgs.TypeName ??
              rawArgs.typeName;
            const rawRole = firstSub.role ?? firstSub.Role ?? rawArgs.Role ?? rawArgs.role;
            const rawPrompt =
              firstSub.prompt ?? firstSub.Prompt ?? rawArgs.Prompt ?? rawArgs.prompt;
            const rawModel = firstSub.model ?? firstSub.Model ?? rawArgs.Model ?? rawArgs.model;

            const statusLower = chunk.status.toLowerCase();
            let mappedStatus: SubagentStatus = 'running';
            if (statusLower === 'pending') {
              mappedStatus = 'pending';
            } else if (statusLower === 'completed') {
              mappedStatus = 'completed';
            } else if (statusLower === 'failed' || statusLower === 'error') {
              mappedStatus = 'error';
            } else if (statusLower === 'cancelled' || statusLower === 'canceled') {
              mappedStatus = 'cancelled';
            }

            this.subagentManager.upsertExternalSubagent({
              id: chunk.toolCallId,
              sessionId,
              parentId: sessionTask.taskState.id,
              typeName: typeof rawTypeName === 'string' && rawTypeName.trim() ? rawTypeName.trim() : undefined,
              role: typeof rawRole === 'string' && rawRole.trim() ? rawRole.trim() : undefined,
              prompt: typeof rawPrompt === 'string' && rawPrompt.trim() ? rawPrompt.trim() : undefined,
              model: typeof rawModel === 'string' && rawModel.trim() ? rawModel.trim() : undefined,
              status: mappedStatus,
              result: mappedStatus === 'completed' ? chunk.output : undefined,
              error: mappedStatus === 'error' || mappedStatus === 'cancelled' ? chunk.output : undefined,
              currentToolSummary:
                mappedStatus === 'running' || mappedStatus === 'pending'
                  ? chunk.title || 'Running native ACP subagent'
                  : undefined,
            });
            this.syncTaskState(sessionTask);
          } else if (chunk.type === 'tool_call') {
            const mcpTool = this.mcpManager.getTool(chunk.name);
            const request: ToolCallRequest = {
              id: chunk.id,
              name: chunk.name,
              arguments: chunk.arguments,
              requiresApproval:
                mcpTool?.requiresApproval ?? this.toolRegistry.getTool(chunk.name)?.requiresApproval ?? false,
            };
            this.emitEvent('tool:request', { ...request, sessionId, taskId: sessionTask.taskState.id });
          }
        },
        abortController.signal,
      );
      if (isSupersededOrAborted()) return;

      sessionTask.mainTurnsCompleted = (sessionTask.mainTurnsCompleted ?? 0) + 1;
      const resolvedTurnUsage = turnUsage ?? result.usage;
      if (resolvedTurnUsage) {
        const turnPrompt = Math.max(0, resolvedTurnUsage.promptTokens || 0);
        const turnCompletion = Math.max(0, resolvedTurnUsage.completionTokens || 0);
        const turnTotal = Math.max(
          0,
          resolvedTurnUsage.totalTokens || turnPrompt + turnCompletion,
        );
        if (turnPrompt > 0 || turnCompletion > 0 || turnTotal > 0) {
          sessionTask.mainUsageReported = true;
          if (!sessionTask.mainReportedUsage) {
            sessionTask.mainReportedUsage = {
              promptTokens: 0,
              completionTokens: 0,
              totalTokens: 0,
            };
          }
          sessionTask.mainReportedUsage.promptTokens += turnPrompt;
          sessionTask.mainReportedUsage.completionTokens += turnCompletion;
          sessionTask.mainReportedUsage.totalTokens += turnTotal;
          if (resolvedTurnUsage.cacheReadTokens) {
            sessionTask.mainReportedUsage.cacheReadTokens =
              (sessionTask.mainReportedUsage.cacheReadTokens || 0) +
              resolvedTurnUsage.cacheReadTokens;
          }
          if (resolvedTurnUsage.cacheWriteTokens) {
            sessionTask.mainReportedUsage.cacheWriteTokens =
              (sessionTask.mainReportedUsage.cacheWriteTokens || 0) +
              resolvedTurnUsage.cacheWriteTokens;
          }
          const turnCost = estimateTokenCostUsd({
            provider: sessionTask.taskState.provider,
            model: sessionTask.taskState.model,
            baseURL: sessionTask.lastProviderBaseUrl,
            inputTokens: turnPrompt,
            outputTokens: turnCompletion,
            cacheReadTokens: resolvedTurnUsage.cacheReadTokens,
            cacheWriteTokens: resolvedTurnUsage.cacheWriteTokens,
            layer: 'production',
          });
          sessionTask.mainEstimatedCostUsd = roundUsd(
            (sessionTask.mainEstimatedCostUsd ?? 0) + turnCost.costUsd,
          );
          sessionTask.mainPricingSource = turnCost.source;
        }
      }

      // 7. Record Assistant message
      const assistantMessage: ChatMessage = {
        id: `msg_asst_${Date.now()}`,
        role: 'assistant',
        content: result.text,
        thinking: result.thinking,
        toolCalls: result.toolCalls,
        timestamp: Date.now(),
      };
      sessionTask.contextManager.addMessage(assistantMessage);
      this.syncTaskState(sessionTask);

      // 7.5. Enforce per-run automation budget limit (tokens & USD cost)
      if (sessionTask.budgetLimit) {
        const currentTokens = sessionTask.mainUsageReported
          ? (sessionTask.mainReportedUsage?.totalTokens ?? 0) +
            (sessionTask.subagentTokenUsage?.totalTokens ?? 0)
          : sessionTask.contextManager.getTokenUsage().totalTokens +
            (sessionTask.subagentTokenUsage?.totalTokens ?? 0);
        const currentCost = roundUsd(
          (sessionTask.mainEstimatedCostUsd ?? 0) +
            (sessionTask.subagentEstimatedCostUsd ?? 0),
        );
        if (
          sessionTask.budgetLimit.maxTokensPerRun !== undefined &&
          currentTokens > sessionTask.budgetLimit.maxTokensPerRun
        ) {
          sessionTask.budgetExceeded = true;
          sessionTask.budgetExceededReason = `Run exceeded maxTokensPerRun (${currentTokens}/${sessionTask.budgetLimit.maxTokensPerRun})`;
          abortController.abort();
          break;
        }
        if (
          sessionTask.budgetLimit.maxCostUsdPerRun !== undefined &&
          currentCost > sessionTask.budgetLimit.maxCostUsdPerRun
        ) {
          sessionTask.budgetExceeded = true;
          sessionTask.budgetExceededReason = `Run exceeded maxCostUsdPerRun ($${currentCost.toFixed(4)}/$${sessionTask.budgetLimit.maxCostUsdPerRun.toFixed(4)})`;
          abortController.abort();
          break;
        }
      }

      // 8. If no tools were called, drain any pending wakeup events before completion gate
      if (!result.toolCalls || result.toolCalls.length === 0) {
        if (this.drainWakeupQueue(sessionTask)) {
          continue;
        }
        const incompleteAcpTools = AntigravityProvider.extractIncompleteAcpTools(result.thinking);
        if (incompleteAcpTools.length > 0 && acpIncompleteContinues < 3) {
          acpIncompleteContinues++;
          sessionTask.contextManager.addMessage({
            id: `msg_acp_cont_${Date.now()}`,
            role: 'user',
            content: `[SYSTEM_NOTIFICATION] 偵測到 ACP 工具 (${incompleteAcpTools.join(', ')}) 處於 in_progress 狀態但回合提前結束。請確認該指令的執行結果（必要時使用 manage_task 查詢狀態），並繼續完成使用者要求的後續修改步驟，請勿僅停留在進度回報。`,
            timestamp: Date.now(),
          });
          this.syncTaskState(sessionTask);
          continue;
        }
        if (incompleteAcpTools.length === 0) {
          acpIncompleteContinues = 0;
        }
        const preGateScopeWarning = await this.auditSessionFileScope(sessionTask);
        if (isSupersededOrAborted()) return;

        const gateResult = await this.pluginManager.runBeforeComplete(pluginCtx);
        if (isSupersededOrAborted()) return;

        if (gateResult.action === 'continue_loop') {
          if (preGateScopeWarning) {
            sessionTask.contextManager.addMessage({
              id: `msg_scope_warn_${Date.now()}`,
              role: 'user',
              content: `[SYSTEM_NOTIFICATION]\n${preGateScopeWarning}`,
              timestamp: Date.now(),
            });
          }
          if (gateResult.injectedMessages) {
            for (const msg of gateResult.injectedMessages) {
              sessionTask.contextManager.addMessage(msg);
            }
          }
          this.syncTaskState(sessionTask);
          continue;
        } else if (gateResult.action === 'complete_with_messages') {
          if (gateResult.appendedMessages) {
            for (const msg of gateResult.appendedMessages) {
              sessionTask.contextManager.addMessage(msg);
            }
          }
          if (preGateScopeWarning) {
            sessionTask.contextManager.addMessage({
              id: `msg_scope_warn_${Date.now()}`,
              role: 'assistant',
              content: preGateScopeWarning,
              timestamp: Date.now(),
            });
          }
          if (this.memoryService) {
            await this.pluginManager.runTaskCompleted(pluginCtx);
          }
          if (isSupersededOrAborted()) return;
          sessionTask.experienceSaved = true;
          this.setStatus(sessionTask, 'completed');
          this.syncTaskState(sessionTask);
          break;
        } else {
          // action === 'allow'
          if (gateResult.appendedMessages) {
            for (const msg of gateResult.appendedMessages) {
              sessionTask.contextManager.addMessage(msg);
            }
          }
          if (preGateScopeWarning) {
            sessionTask.contextManager.addMessage({
              id: `msg_scope_warn_${Date.now()}`,
              role: 'assistant',
              content: preGateScopeWarning,
              timestamp: Date.now(),
            });
          }

          await this.pluginManager.runTaskCompleted(pluginCtx);
          if (isSupersededOrAborted()) return;
          this.setStatus(sessionTask, 'completed');
          this.syncTaskState(sessionTask);
          break;
        }
      }

      // 9. Execute tool calls through plugin middleware pipeline
      for (const toolCall of result.toolCalls) {
        if (isSupersededOrAborted()) break;
        await this.executeSingleToolCall(sessionTask, provider, pluginCtx, toolCall, {
          recordToolMessage: true,
          signal: abortController.signal,
        });
      }
    }

    if (sessionTask.runId !== runId) {
      return;
    }

    // Check if max turns limit was reached without natural completion
    if (
      !isSupersededOrAborted() &&
      sessionTask.taskState.currentTurn >= sessionTask.taskState.maxTurns &&
      sessionTask.taskState.status !== 'completed' &&
      sessionTask.taskState.status !== 'cancelled'
    ) {
      const scopeWarning = await this.auditSessionFileScope(sessionTask);
      const pauseContent = scopeWarning
        ? `⚠️ **已達到單次執行輪數上限 (${sessionTask.taskState.maxTurns} 輪)**：為確保 Token 消耗安全與防止潛在迴圈，任務已自動暫停。\n\n*💡 若尚未完成全部工作，請直接在下方回覆「**繼續**」讓 Agent 接續執行。*\n\n${scopeWarning}`
        : `⚠️ **已達到單次執行輪數上限 (${sessionTask.taskState.maxTurns} 輪)**：為確保 Token 消耗安全與防止潛在迴圈，任務已自動暫停。\n\n*💡 若尚未完成全部工作，請直接在下方回覆「**繼續**」讓 Agent 接續執行。*`;
      const pauseMsg: ChatMessage = {
        id: `msg_limit_${Date.now()}`,
        role: 'assistant',
        content: pauseContent,
        timestamp: Date.now(),
      };
      sessionTask.contextManager.addMessage(pauseMsg);
      if (this.memoryService) {
        await this.pluginManager.runTaskCompleted(pluginCtx);
      }
      sessionTask.experienceSaved = true;
      this.setStatus(sessionTask, 'completed');
      this.syncTaskState(sessionTask);
    }

    if (sessionTask.wakeupQueue.length === 0) {
      if (provider instanceof AntigravityProvider) {
        await provider.releaseSession(sessionId).catch(() => {});
      } else {
        await AGY_ACP_SESSION_POOL.evictBySessionId(sessionId, {
          includeSubagents: false,
        }).catch(() => {});
        HARNI_ACP_MCP_BRIDGE.unregisterBySessionId(sessionId, { includeSubagents: false });
      }
    }

    if (sessionTask.pendingExperiencePromise) {
      try {
        await sessionTask.pendingExperiencePromise;
      } catch {
        // Safe to ignore, warning is already logged inside autoSynthesizeAndSaveExperience
      }
    }

    const expPlugin = this.pluginManager.getPlugin<ExperienceLearningPlugin>('harni.experience-learning');
    if (expPlugin) {
      await expPlugin.awaitPendingSaves(sessionId);
    }
    await this.compactionFlusher?.awaitPending(sessionId);
  }

  private async executeAcpBridgedToolCall(
    sessionTask: SessionTask,
    provider: BaseLLMProvider,
    pluginCtx: WorkflowPluginContext,
    toolCall: ToolCall,
    signal?: AbortSignal,
  ): Promise<ToolResult> {
    const mcpTool = this.mcpManager.getTool(toolCall.name);
    const tool = this.toolRegistry.getTool(toolCall.name);
    const requiresApproval = sessionTask.unattendedGuard
      ? false
      : (mcpTool?.requiresApproval ?? tool?.requiresApproval ?? false) && !this.autoApprove;
    this.emitEvent('tool:request', {
      id: toolCall.id,
      name: toolCall.name,
      arguments: toolCall.arguments,
      requiresApproval,
      sessionId: sessionTask.sessionId,
      taskId: sessionTask.taskState.id,
    });
    return await this.executeSingleToolCall(sessionTask, provider, pluginCtx, toolCall, {
      recordToolMessage: false,
      restoreStatusAfter: 'thinking',
      signal,
    });
  }

  private async executeSingleToolCall(
    sessionTask: SessionTask,
    provider: BaseLLMProvider,
    pluginCtx: WorkflowPluginContext,
    toolCall: ToolCall,
    options?: {
      recordToolMessage?: boolean;
      restoreStatusAfter?: AgentStatus;
      signal?: AbortSignal;
    },
  ): Promise<ToolResult> {
    const { sessionId } = sessionTask;
    const callRunId = sessionTask.runId;
    const effectiveSignal = options?.signal ?? sessionTask.abortController?.signal;
    const tool = this.toolRegistry.getTool(toolCall.name);
    const mcpTool = this.mcpManager.getTool(toolCall.name);
    const canonicalToolName = this.toolRegistry.resolveToolName(toolCall.name);
    const requiresApproval = sessionTask.unattendedGuard
      ? false
      : (mcpTool?.requiresApproval ?? tool?.requiresApproval ?? false) && !this.autoApprove;

    const mcpToolAllowedReadOnly = mcpTool
      ? this.mcpManager.isToolAllowedForReadOnly(toolCall.name)
      : true;

    const normalizedToolCall: ToolCall = mcpTool
      ? toolCall
      : {
          ...toolCall,
          arguments: normalizeToolArguments(
            canonicalToolName,
            (toolCall.arguments ?? {}) as Record<string, unknown>,
          ),
        };

    const toolGuardActive = this.pluginManager.isPluginEnabled('harni.tool-guard');
    const toolCtx: ToolCallMiddlewareContext = {
      toolCall: normalizedToolCall,
      canonicalToolName,
      requiresApproval,
      isMcpTool: Boolean(mcpTool),
      mcpToolAllowedReadOnly,
      metadata: { toolGuardEnabled: toolGuardActive },
    };

    const execContext: ToolExecutionContext = {
      workspaceRoot: sessionTask.workspaceRoot,
      mainWorkspaceRoot: sessionTask.mainWorkspaceRoot || this.workspaceRoot,
      secretGuard: sessionTask.secretGuard,
      sessionId: sessionTask.sessionId,
      taskId: sessionTask.taskState.id,
      depth: 0,
      provider: sessionTask.taskState.provider,
      model: sessionTask.taskState.model,
      locale: sessionTask.locale,
      modelTierMap: sessionTask.modelTierMap,
      apiKey: provider.getApiKey() || this.apiKey,
      baseURL: provider.getBaseURL() || this.baseURL,
      anthropicOAuth: sessionTask.anthropicOAuth,
      openaiOAuth: sessionTask.openaiOAuth,
      openaiAccountId: sessionTask.openaiAccountId,
      localOnlyMode: this.localOnlyMode,
      osSandboxConfig: sessionTask.osSandboxConfig ?? this.getOsSandboxConfig(),
      fileScopePolicy: sessionTask.fileScopePolicy,
      isReadOnlyAgent: sessionTask.taskState.mode === 'ask',
      subagentManager: this.subagentManager,
      schedulerService: this.schedulerService,
      swarmBoardService: this.swarmBoardService,
      memoryService: this.memoryService,
      getSessionMessages: () => sessionTask.contextManager.getMessages(),
      getAvailableModelsWithQuota: () =>
        this.quotaProvider ? this.quotaProvider() : Promise.resolve(null),
      resolveForkMessages: (source: string) =>
        this.subagentManager.resolveForkMessages(
          sessionTask.sessionId,
          source,
          () => sessionTask.contextManager.getMessages(),
        ),
      parentSignal: effectiveSignal,
      skipInlineDiagnostics: this.pluginManager.hasPlugin('harni.syntax-diagnostics'),
      onCodeModified: () => {
        sessionTask.codeModified = true;
        sessionTask.hasModifiedCodeInTask = true;
      },
      onFileDiff: (diff: FileDiff) => {
        this.emitEvent('file:diff', { ...diff, sessionId, taskId: sessionTask.taskState.id });
      },
      onDiagnostics: (diag) => {
        this.emitEvent('file:diagnostics', {
          ...diag,
          sessionId,
          taskId: sessionTask.taskState.id,
        });
      },
      onTerminalData: (data: string) => {
        this.emitEvent('terminal:data', { data: redactSecrets(data).text, sessionId });
      },
      executeTerminalCommand: this.executeTerminalCommand,
      askQuestion: sessionTask.unattendedGuard
        ? async () => ({
            answers: [],
            customInput: 'Interactive questions are disabled in unattended automation runs',
          })
        : async (params) => {
        if (effectiveSignal?.aborted) {
          return { answers: [], customInput: 'Task cancelled by user' };
        }
        this.setStatus(sessionTask, 'waiting_user_input');
        this.emitEvent('question:ask', {
          toolCallId: toolCall.id,
          question: params.question,
          options: params.options,
          isMultiSelect: params.isMultiSelect,
          allowCustomInput: params.allowCustomInput ?? true,
          sessionId,
          taskId: sessionTask.taskState.id,
        });

        const answer = await new Promise<{ answers: string[]; customInput?: string }>(
          (resolve) => {
            let settled = false;
            const finish = (ans: { answers: string[]; customInput?: string }) => {
              if (settled) return;
              settled = true;
              effectiveSignal?.removeEventListener('abort', onAbort);
              if (sessionTask.pendingQuestion?.toolCallId === toolCall.id) {
                sessionTask.pendingQuestion = null;
              }
              resolve(ans);
            };
            const onAbort = () => {
              finish({ answers: [], customInput: 'Task cancelled by user' });
            };
            if (effectiveSignal?.aborted) {
              onAbort();
              return;
            }
            effectiveSignal?.addEventListener('abort', onAbort, { once: true });
            sessionTask.pendingQuestion = {
              toolCallId: toolCall.id,
              resolve: (ans) => finish(ans),
            };
          },
        );

        if (!effectiveSignal?.aborted && sessionTask.runId === callRunId) {
          this.setStatus(sessionTask, 'executing_tool');
        }
        if (
          !effectiveSignal?.aborted &&
          sessionTask.runId === callRunId &&
          answer.customInput !== 'Task cancelled by user' &&
          answer.customInput !== 'Superseded by new prompt' &&
          (answer.answers.length > 0 || Boolean(answer.customInput?.trim()))
        ) {
          const expPlugin = this.pluginManager.getPlugin<ExperienceLearningPlugin>(
            'harni.experience-learning',
          );
          expPlugin?.recordQuestionDecision(pluginCtx, {
            question: params.question,
            answers: answer.answers,
            customInput: answer.customInput?.trim() || undefined,
          });
        }
        return answer;
      },
      ...(provider instanceof AntigravityProvider || provider.providerType === 'antigravity'
        ? {}
        : {
            runContrastiveProbe: async (
              probeParams: ContrastiveProbeParams,
            ): Promise<ContrastiveProbeResult> => {
              const llmCaller = async (promptText: string): Promise<string> => {
                const comp = await provider.streamCompletion(
                  [
                    {
                      id: `msg_probe_${Date.now()}`,
                      role: 'user',
                      content: promptText,
                      timestamp: Date.now(),
                    },
                  ],
                  'You are an expert evaluator assessing and comparing code solution candidates.',
                  [],
                  () => {},
                  effectiveSignal,
                );
                return comp.text;
              };

              const probeResult = await ContrastiveProbeRunner.evaluateCandidates({
                taskDescription: probeParams.taskDescription,
                candidates: probeParams.candidates,
                llmCaller,
              });
              this.emitEvent('probe:result', {
                sessionId,
                taskId: sessionTask.taskState.id,
                result: probeResult,
              });
              return probeResult;
            },
          }),
    };

    const coreExecutor = async (): Promise<ToolResult> => {
      this.setStatus(sessionTask, 'executing_tool');
      const liveArgs = (toolCtx.toolCall.arguments ?? {}) as Record<string, unknown>;
      if (mcpTool) {
        return await this.mcpManager.callTool(toolCtx.toolCall.name, liveArgs);
      } else {
        return await this.toolRegistry.executeTool(
          toolCtx.toolCall.name,
          liveArgs,
          execContext,
        );
      }
    };

    let toolResult: ToolResult;
    if (sessionTask.unattendedGuard) {
      const guardDecision = await sessionTask.unattendedGuard.evaluate(
        normalizedToolCall,
        canonicalToolName,
        sessionTask.workspaceRoot,
      );
      if (!guardDecision.allowed) {
        toolResult = {
          toolCallId: toolCall.id,
          isError: true,
          output:
            guardDecision.message ||
            `Tool '${toolCall.name}' denied by unattended automation guard.`,
          summary: guardDecision.summary || `Denied ${toolCall.name}`,
        };
        this.emitEvent('tool:result', { ...toolResult, sessionId, taskId: sessionTask.taskState.id });
        if (options?.recordToolMessage !== false) {
          sessionTask.contextManager.addMessage({
            id: `msg_tool_${Date.now()}`,
            role: 'tool',
            name: toolCall.name,
            content: String(toolResult.output),
            toolCallId: toolCall.id,
            toolResult,
            timestamp: Date.now(),
          });
        }
        this.syncTaskState(sessionTask);
        return toolResult;
      }
    }

    if (
      !toolGuardActive &&
      hasActiveFileScope(sessionTask.fileScopePolicy) &&
      isFileScopeCheckedTool(canonicalToolName)
    ) {
      const rawTargetPath = normalizedToolCall.arguments.path;
      if (typeof rawTargetPath === 'string' && rawTargetPath.trim().length > 0) {
        const scopeCheck = isPathWritable(
          rawTargetPath.trim(),
          sessionTask.workspaceRoot,
          sessionTask.fileScopePolicy,
        );
        if (!scopeCheck.allowed) {
          toolResult = {
            toolCallId: toolCall.id,
            isError: true,
            output:
              scopeCheck.message ||
              `File '${scopeCheck.normalizedPath}' is outside the allowed file scope.`,
            summary: `Blocked ${toolCall.name} outside file scope: ${scopeCheck.normalizedPath}`,
          };
          this.emitEvent('tool:result', { ...toolResult, sessionId, taskId: sessionTask.taskState.id });
          if (options?.recordToolMessage !== false) {
            sessionTask.contextManager.addMessage({
              id: `msg_tool_${Date.now()}`,
              role: 'tool',
              name: toolCall.name,
              content: String(toolResult.output),
              toolCallId: toolCall.id,
              toolResult,
              timestamp: Date.now(),
            });
          }
          this.syncTaskState(sessionTask);
          return toolResult;
        }
      }
    }

    try {
      toolResult = await this.pluginManager.executeToolWithMiddleware(
        pluginCtx,
        toolCtx,
        async () => {
          try {
            return await coreExecutor();
          } catch (toolErr: unknown) {
            const errText = toolErr instanceof Error ? toolErr.message : String(toolErr);
            return {
              toolCallId: toolCall.id,
              isError: true,
              output: `工具執行失敗 (${toolCall.name}): ${errText}`,
              summary: `Error executing ${toolCall.name}`,
            };
          }
        },
      );
    } catch (toolErr: unknown) {
      const errText = toolErr instanceof Error ? toolErr.message : String(toolErr);
      toolResult = {
        toolCallId: toolCall.id,
        isError: true,
        output: `工具執行失敗 (${toolCall.name}): ${errText}`,
        summary: `Error executing ${toolCall.name}`,
      };
    }

    toolResult.toolCallId = toolCall.id;

    if (sessionTask.runId !== callRunId) {
      return toolResult;
    }

    // Keep sessionTask tracking in sync
    if (!toolResult.isError) {
      const toolSummary =
        toolResult.summary || `${toolCall.name} executed successfully`;
      sessionTask.successfulActions.push(toolSummary);
      if (sessionTask.successfulActions.length > 15) {
        sessionTask.successfulActions.shift();
      }

      if (
        canonicalToolName === 'write_file' ||
        canonicalToolName === 'edit_file' ||
        canonicalToolName === 'write_to_file' ||
        canonicalToolName === 'replace_file_content'
      ) {
        const effectiveArgs = (toolCtx.toolCall.arguments ?? {}) as Record<string, unknown>;
        const targetPath = String(
          effectiveArgs.path ??
            effectiveArgs.TargetFile ??
            effectiveArgs.AbsolutePath ??
            '',
        );
        if (targetPath) {
          sessionTask.modifiedFiles.add(targetPath);
        }
        if (AutoTestRunner.isCodeFile(targetPath)) {
          sessionTask.codeModified = true;
          sessionTask.hasModifiedCodeInTask = true;
        }
      }
    } else {
      const errSummary =
        toolResult.summary ||
        (typeof toolResult.output === 'string'
          ? toolResult.output.slice(0, 200)
          : `Error executing ${toolCall.name}`);
      sessionTask.encounteredErrors.push(errSummary);
      if (sessionTask.encounteredErrors.length > 5) {
        sessionTask.encounteredErrors.shift();
      }
    }

    // Emit tool result event
    this.emitEvent('tool:result', { ...toolResult, sessionId, taskId: sessionTask.taskState.id });

    if (options?.recordToolMessage !== false) {
      const toolOutputStr =
        typeof toolResult.output === 'string'
          ? toolResult.output
          : JSON.stringify(toolResult.output);

      // Record Tool message
      const toolMsg: ChatMessage = {
        id: `msg_tool_${Date.now()}`,
        role: 'tool',
        name: toolCall.name,
        content: toolOutputStr,
        toolCallId: toolCall.id,
        toolResult,
        timestamp: Date.now(),
      };
      sessionTask.contextManager.addMessage(toolMsg);
    }

    this.syncTaskState(sessionTask);

    if (options?.restoreStatusAfter && sessionTask.taskState.status === 'executing_tool') {
      this.setStatus(sessionTask, options.restoreStatusAfter);
    }

    return toolResult;
  }

  /**
   * User approval callback for pending tool actions
   */
  public handleApproval(
    toolCallId: string,
    approved: boolean,
    feedback?: string,
    sessionId?: string,
  ): boolean {
    if (sessionId) {
      const task = this.tasksBySession.get(sessionId);
      if (task?.pendingApproval && task.pendingApproval.toolCallId === toolCallId) {
        task.pendingApproval.resolve(approved, feedback);
        task.pendingApproval = null;
        return true;
      }
    }
    for (const task of this.tasksBySession.values()) {
      if (task.pendingApproval && task.pendingApproval.toolCallId === toolCallId) {
        task.pendingApproval.resolve(approved, feedback);
        task.pendingApproval = null;
        return true;
      }
    }
    return false;
  }

  /**
   * User answer callback for pending question actions
   */
  public handleAnswerQuestion(
    toolCallId: string,
    answers: string[],
    customInput?: string,
    sessionId?: string,
  ): boolean {
    if (sessionId) {
      const task = this.tasksBySession.get(sessionId);
      if (task?.pendingQuestion && task.pendingQuestion.toolCallId === toolCallId) {
        task.pendingQuestion.resolve({ answers, customInput });
        task.pendingQuestion = null;
        return true;
      }
    }
    for (const task of this.tasksBySession.values()) {
      if (task.pendingQuestion && task.pendingQuestion.toolCallId === toolCallId) {
        task.pendingQuestion.resolve({ answers, customInput });
        task.pendingQuestion = null;
        return true;
      }
    }
    return false;
  }

  /**
   * Cancel ongoing task for a specific session or all sessions
   */
  public cancelTask(target?: string | { taskId?: string; sessionId?: string }): void {
    const targetSessionId = typeof target === 'string' ? target : target?.sessionId;
    const targetTaskId = typeof target === 'object' ? target.taskId : undefined;

    if (targetSessionId) {
      this.subagentManager.abortSessionSubagents(targetSessionId);
    } else {
      this.subagentManager.manageSubagents('kill_all');
    }

    if (targetSessionId) {
      this.schedulerService.cancelSessionSchedules(targetSessionId, false);
      const task = this.tasksBySession.get(targetSessionId);
      if (task) {
        task.wakeupQueue = [];
        task.abortController?.abort();
        if (task.pendingApproval) {
          task.pendingApproval.resolve(false, 'Task cancelled by user');
          task.pendingApproval = null;
        }
        if (task.pendingQuestion) {
          task.pendingQuestion.resolve({ answers: [], customInput: 'Task cancelled by user' });
          task.pendingQuestion = null;
        }
        this.setStatus(task, 'cancelled');
        if (task.lastProvider instanceof AntigravityProvider) {
          void task.lastProvider.releaseSession(targetSessionId).catch(() => {});
        }
      }
      void AGY_ACP_SESSION_POOL.evictBySessionId(targetSessionId);
      HARNI_ACP_MCP_BRIDGE.unregisterBySessionId(targetSessionId);
      return;
    }

    if (targetTaskId) {
      for (const task of this.tasksBySession.values()) {
        if (task.taskState.id === targetTaskId) {
          this.schedulerService.cancelSessionSchedules(task.sessionId, false);
          task.wakeupQueue = [];
          task.abortController?.abort();
          if (task.pendingApproval) {
            task.pendingApproval.resolve(false, 'Task cancelled by user');
            task.pendingApproval = null;
          }
          if (task.pendingQuestion) {
            task.pendingQuestion.resolve({ answers: [], customInput: 'Task cancelled by user' });
            task.pendingQuestion = null;
          }
          this.setStatus(task, 'cancelled');
          if (task.lastProvider instanceof AntigravityProvider) {
            void task.lastProvider.releaseSession(task.sessionId).catch(() => {});
          }
          void AGY_ACP_SESSION_POOL.evictBySessionId(task.sessionId);
          HARNI_ACP_MCP_BRIDGE.unregisterBySessionId(task.sessionId);
          return;
        }
      }
      return;
    }

    // Only if target is completely omitted or empty do we cancel all sessions
    for (const task of this.tasksBySession.values()) {
      this.schedulerService.cancelSessionSchedules(task.sessionId, false);
      task.wakeupQueue = [];
      task.abortController?.abort();
      if (task.pendingApproval) {
        task.pendingApproval.resolve(false, 'Task cancelled by user');
        task.pendingApproval = null;
      }
      if (task.pendingQuestion) {
        task.pendingQuestion.resolve({ answers: [], customInput: 'Task cancelled by user' });
        task.pendingQuestion = null;
      }
      this.setStatus(task, 'cancelled');
      if (task.lastProvider instanceof AntigravityProvider) {
        void task.lastProvider.releaseSession(task.sessionId).catch(() => {});
      }
    }
    void AGY_ACP_SESSION_POOL.shutdown();
    void HARNI_ACP_MCP_BRIDGE.close();
  }

  private enqueueWakeupEvent(sessionId: string, event: WakeupEvent): void {
    const sessionTask = this.tasksBySession.get(sessionId);
    if (!sessionTask) return;
    if (sessionTask.taskState.status === 'cancelled') return;

    sessionTask.wakeupQueue.push(event);
    this.emitEvent('wakeup:queued', {
      sessionId,
      source: event.source,
      sourceId: event.sourceId,
      summary: event.summary,
    });

    if (
      !sessionTask.isLoopRunning &&
      (sessionTask.taskState.status === 'completed' || sessionTask.taskState.status === 'idle')
    ) {
      void this.wakeSession(sessionTask);
    }
  }

  private drainWakeupQueue(sessionTask: SessionTask): boolean {
    if (sessionTask.wakeupQueue.length === 0) {
      return false;
    }

    const events = sessionTask.wakeupQueue.splice(0, sessionTask.wakeupQueue.length);
    const lines = events.map((ev, idx) => {
      const tag = ev.sourceId ? `${ev.source}:${ev.sourceId}` : ev.source;
      return `[${idx + 1}] (${tag}) ${ev.summary}\n${ev.payloadText}`;
    });

    const notifMsg: ChatMessage = {
      id: `msg_wakeup_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      content: `[SYSTEM_NOTIFICATION — Reactive Wakeup]\n${lines.join('\n\n')}`,
      timestamp: Date.now(),
    };
    sessionTask.contextManager.addMessage(notifMsg);
    this.syncTaskState(sessionTask);
    return true;
  }

  private async wakeSession(sessionTask: SessionTask): Promise<void> {
    if (
      sessionTask.isLoopRunning ||
      sessionTask.taskState.status === 'cancelled' ||
      !sessionTask.lastProvider ||
      sessionTask.wakeupQueue.length === 0
    ) {
      return;
    }

    const { sessionId } = sessionTask;
    const taskId = sessionTask.taskState.id;
    const provider = sessionTask.lastProvider;
    const abortController = new AbortController();
    const currentRunId = ++sessionTask.runId;

    sessionTask.abortController = abortController;
    sessionTask.taskState.currentTurn = 0;
    this.setStatus(sessionTask, 'thinking');
    this.emitEvent('task:status', { status: 'thinking', taskId, sessionId });

    const pluginCtx = this.createPluginContext(sessionTask, abortController.signal, provider);
    await this.executeSessionLoop(sessionTask, provider, abortController, pluginCtx, currentRunId);
  }

  private async executeSessionLoop(
    sessionTask: SessionTask,
    provider: BaseLLMProvider,
    abortController: AbortController,
    pluginCtx: WorkflowPluginContext,
    runId: number,
  ): Promise<void> {
    const { sessionId } = sessionTask;
    const taskId = sessionTask.taskState.id;

    let loopPromise!: Promise<void>;
    loopPromise = (async () => {
      sessionTask.isLoopRunning = true;
      try {
        await this.runLoop(sessionTask, provider, abortController, runId);
      } catch (err: unknown) {
        if (sessionTask.runId !== runId) {
          return;
        }
        if (abortController.signal.aborted || sessionTask.abortController?.signal.aborted) {
          this.setStatus(sessionTask, 'cancelled');
        } else {
          const errorMsg = err instanceof Error ? err.message : String(err);
          this.setStatus(sessionTask, 'error');

          const errorResult = await this.pluginManager.runTaskError(pluginCtx, err);
          if (sessionTask.runId !== runId) {
            return;
          }
          if (errorResult && errorResult.handled && errorResult.customMessage) {
            sessionTask.contextManager.addMessage(errorResult.customMessage);
          } else {
            const errChatMsg: ChatMessage = {
              id: `msg_err_${Date.now()}`,
              role: 'assistant',
              content: `❌ **執行發生錯誤**:\n\n${errorMsg}`,
              timestamp: Date.now(),
            };
            sessionTask.contextManager.addMessage(errChatMsg);
            this.emitEvent('error', { code: 'TASK_ERROR', message: errorMsg, sessionId, taskId });
          }
        }
      } finally {
        if (sessionTask.activeLoopPromise === loopPromise) {
          sessionTask.activeLoopPromise = null;
        }
        if (sessionTask.runId === runId) {
          if (hasActiveFileScope(sessionTask.fileScopePolicy)) {
            const finalScopeWarning = await this.auditSessionFileScope(sessionTask);
            if (finalScopeWarning) {
              sessionTask.contextManager.addMessage({
                id: `msg_scope_warn_${Date.now()}`,
                role: 'assistant',
                content: finalScopeWarning,
                timestamp: Date.now(),
              });
            }
          }
          if (sessionTask.abortController === abortController) {
            sessionTask.isLoopRunning = false;
            sessionTask.abortController = null;
            sessionTask.pendingApproval = null;
            sessionTask.pendingQuestion = null;
          }
          this.syncTaskState(sessionTask);
          const willWakeImmediately =
            !sessionTask.isLoopRunning &&
            sessionTask.wakeupQueue.length > 0 &&
            (sessionTask.taskState.status === 'completed' || sessionTask.taskState.status === 'idle');
          if (willWakeImmediately) {
            void this.wakeSession(sessionTask);
          } else if (!sessionTask.isLoopRunning) {
            if (provider instanceof AntigravityProvider) {
              await provider.releaseSession(sessionId).catch(() => {});
            } else {
              await AGY_ACP_SESSION_POOL.evictBySessionId(sessionId, {
                includeSubagents: false,
              }).catch(() => {});
              HARNI_ACP_MCP_BRIDGE.unregisterBySessionId(sessionId, { includeSubagents: false });
            }
          }
        }
      }
    })();

    sessionTask.activeLoopPromise = loopPromise;
    await loopPromise;
  }

  private async auditSessionFileScope(sessionTask: SessionTask): Promise<string | undefined> {
    if (!hasActiveFileScope(sessionTask.fileScopePolicy)) {
      return undefined;
    }
    try {
      const audit = await auditAndRevertOutOfScopeChanges({
        workspaceRoot: sessionTask.workspaceRoot,
        policy: sessionTask.fileScopePolicy,
        gitCheckpointService: this.gitCheckpointService,
        baselineChangedFiles: sessionTask.baselineChangedFiles,
      });
      if (audit.revertedFiles.length > 0) {
        const revertedSet = new Set(audit.revertedFiles.map((f) => f.replace(/\\/g, '/')));
        for (const f of Array.from(sessionTask.modifiedFiles)) {
          const norm = f.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
          if (revertedSet.has(norm)) {
            sessionTask.modifiedFiles.delete(f);
          }
        }
      }
      return formatScopeViolationWarning(audit);
    } catch {
      return undefined;
    }
  }

  private async autoSynthesizeAndSaveExperience(sessionTask: SessionTask): Promise<void> {
    const expManager =
      this.getExperienceManagerForRoot(sessionTask.mainWorkspaceRoot || sessionTask.workspaceRoot) ??
      this.experienceManager;

    if (!this.experienceLearningEnabled || !expManager) {
      return;
    }
    if (!sessionTask.hasModifiedCodeInTask && sessionTask.modifiedFiles.size === 0) {
      return;
    }

    try {
      const userMessages = sessionTask.contextManager.getMessages().filter((m) => m.role === 'user');
      const lastUserMsg = userMessages[userMessages.length - 1];
      const taskDescription =
        sessionTask.taskState.prompt?.trim() || (lastUserMsg ? lastUserMsg.content : '');
      if (!taskDescription.trim()) return;

      const synthesized = expManager.synthesizeFromResolution({
        taskDescription,
        successfulActions: [...sessionTask.successfulActions],
        encounteredErrors: [...sessionTask.encounteredErrors],
        keyFiles: Array.from(sessionTask.modifiedFiles),
      });

      await expManager.saveExperience(synthesized);
    } catch (expErr) {
      console.warn('[Engine] Failed to auto-synthesize and save experience:', expErr);
    }
  }

  private setStatus(sessionTask: SessionTask, status: AgentStatus): void {
    sessionTask.taskState.status = status;
    sessionTask.taskState.updatedAt = Date.now();
    this.emitEvent('task:status', {
      status,
      taskId: sessionTask.taskState.id,
      sessionId: sessionTask.sessionId,
    });

    if (status === 'completed' && !sessionTask.experienceSaved) {
      sessionTask.experienceSaved = true;
      const expPlugin = this.pluginManager.getPlugin<ExperienceLearningPlugin>('harni.experience-learning');
      if (!expPlugin) {
        sessionTask.pendingExperiencePromise = this.autoSynthesizeAndSaveExperience(sessionTask);
      }
    }
  }

  private syncTaskState(sessionTask: SessionTask): void {
    sessionTask.taskState.messages = sessionTask.contextManager?.getMessages() || [];
    sessionTask.taskState.subagents = this.subagentManager.getInstancesBySession(sessionTask.sessionId);
    const ctxUsage = sessionTask.contextManager?.getTokenUsage() || {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    };
    const subUsage = sessionTask.subagentTokenUsage || {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    };
    sessionTask.taskState.tokenUsage = {
      promptTokens: (ctxUsage.promptTokens || 0) + (subUsage.promptTokens || 0),
      completionTokens: (ctxUsage.completionTokens || 0) + (subUsage.completionTokens || 0),
      totalTokens: (ctxUsage.totalTokens || 0) + (subUsage.totalTokens || 0),
      cacheReadTokens:
        (ctxUsage.cacheReadTokens || 0) + (subUsage.cacheReadTokens || 0) || undefined,
      cacheWriteTokens:
        (ctxUsage.cacheWriteTokens || 0) + (subUsage.cacheWriteTokens || 0) || undefined,
    };
    const breakdown = this.buildSessionUsageBreakdown(sessionTask);
    sessionTask.taskState.usageBreakdown = breakdown;
    this.usageTrackingService.persistBreakdownIfActive(breakdown);
    sessionTask.taskState.updatedAt = Date.now();
    this.emitEvent('task:state', {
      ...sessionTask.taskState,
      sessionId: sessionTask.sessionId,
    });
  }

  private async handleSubagentToolApproval(
    sessionId: string,
    request: ToolCallRequest & { subagentId: string; subagentRole: string },
    signal?: AbortSignal,
    options?: { force?: boolean },
  ): Promise<{ approved: boolean; feedback?: string }> {
    if (this.autoApprove && !options?.force) {
      return { approved: true };
    }
    if (signal?.aborted) {
      return { approved: false, feedback: 'Subagent cancelled' };
    }

    const previousQueue = this.subagentApprovalQueues.get(sessionId) || Promise.resolve();
    let releaseQueue: () => void;
    const currentQueue = new Promise<void>((r) => {
      releaseQueue = r;
    });
    this.subagentApprovalQueues.set(
      sessionId,
      previousQueue.then(
        () => currentQueue,
        () => currentQueue,
      ),
    );

    await previousQueue;
    try {
      if (signal?.aborted) {
        return { approved: false, feedback: 'Subagent cancelled' };
      }
      const sessionTask = this.tasksBySession.get(sessionId);
      if (!sessionTask) {
        return { approved: false, feedback: 'Session not found' };
      }
      return await new Promise<{ approved: boolean; feedback?: string }>((resolve) => {
        let finished = false;
        const finish = (result: { approved: boolean; feedback?: string }) => {
          if (finished) return;
          finished = true;
          if (signal) {
            signal.removeEventListener('abort', onAbort);
          }
          if (sessionTask.pendingApproval?.toolCallId === request.id) {
            sessionTask.pendingApproval = null;
            this.setStatus(sessionTask, 'executing_tool');
          }
          if (
            !result.approved &&
            !signal?.aborted &&
            result.feedback !== 'Subagent cancelled'
          ) {
            this.recordApprovalRejectionFeedback(
              sessionTask,
              request.name,
              request.arguments,
              result.feedback,
              sessionTask.abortController?.signal,
              sessionTask.lastProvider,
            );
          }
          resolve(result);
        };

        const onAbort = () => {
          finish({ approved: false, feedback: 'Subagent cancelled' });
        };

        if (signal?.aborted) {
          finish({ approved: false, feedback: 'Subagent cancelled' });
          return;
        }

        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true });
        }

        sessionTask.pendingApproval = {
          toolCallId: request.id,
          resolve: (approved: boolean, feedback?: string) => {
            finish({ approved, feedback });
          },
        };

        this.emitEvent('tool:request', {
          ...request,
          requiresApproval: true,
          sessionId,
          taskId: sessionTask.taskState.id,
        });
        this.setStatus(sessionTask, 'waiting_approval');
      });
    } finally {
      releaseQueue!();
    }
  }

  private async handleSubagentAskQuestion(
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
  ): Promise<{ answers: string[]; customInput?: string }> {
    if (signal?.aborted) {
      return { answers: [] };
    }

    const previousQueue = this.subagentQuestionQueues.get(sessionId) || Promise.resolve();
    let releaseQueue: () => void;
    const currentQueue = new Promise<void>((r) => {
      releaseQueue = r;
    });
    this.subagentQuestionQueues.set(
      sessionId,
      previousQueue.then(
        () => currentQueue,
        () => currentQueue,
      ),
    );

    await previousQueue;
    try {
      if (signal?.aborted) {
        return { answers: [] };
      }
      const sessionTask = this.tasksBySession.get(sessionId);
      if (!sessionTask) {
        return { answers: [] };
      }

      const toolCallId = `sub_q_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

      return await new Promise<{ answers: string[]; customInput?: string }>((resolve) => {
        let finished = false;
        const finish = (result: { answers: string[]; customInput?: string }) => {
          if (finished) return;
          finished = true;
          if (signal) {
            signal.removeEventListener('abort', onAbort);
          }
          if (sessionTask.pendingQuestion?.toolCallId === toolCallId) {
            sessionTask.pendingQuestion = null;
            this.setStatus(sessionTask, 'thinking');
          }
          if (
            !signal?.aborted &&
            result.customInput !== 'Task cancelled by user' &&
            result.customInput !== 'Superseded by new prompt' &&
            (result.answers.length > 0 || Boolean(result.customInput?.trim()))
          ) {
            const expPlugin = this.pluginManager.getPlugin<ExperienceLearningPlugin>(
              'harni.experience-learning',
            );
            if (expPlugin) {
              const pluginCtx = this.createPluginContext(
                sessionTask,
                sessionTask.abortController?.signal,
                sessionTask.lastProvider,
              );
              expPlugin.recordQuestionDecision(pluginCtx, {
                question: params.question,
                answers: result.answers,
                customInput: result.customInput?.trim() || undefined,
              });
            }
          }
          resolve(result);
        };

        const onAbort = () => {
          finish({ answers: [] });
        };

        if (signal?.aborted) {
          finish({ answers: [] });
          return;
        }

        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true });
        }

        sessionTask.pendingQuestion = {
          toolCallId,
          resolve: (answer) => {
            finish(answer);
          },
        };

        this.emitEvent('question:ask', {
          toolCallId,
          question: params.question,
          options: params.options,
          isMultiSelect: params.isMultiSelect,
          allowCustomInput: params.allowCustomInput ?? true,
          sessionId,
          taskId: sessionTask.taskState.id,
          subagentId: params.subagentId,
          subagentRole: params.subagentRole,
        });
        this.setStatus(sessionTask, 'waiting_user_input');
      });
    } finally {
      releaseQueue!();
    }
  }

  /**
   * Rollback workspace to a checkpoint (One-Click Revert)
   */
  public async rollbackCheckpoint(
    sessionId?: string,
    checkpointId?: string,
  ): Promise<{ success: boolean; message: string }> {
    const targetSession = sessionId ? this.tasksBySession.get(sessionId) : undefined;
    const targetRoot =
      targetSession?.mainWorkspaceRoot || targetSession?.workspaceRoot || this.workspaceRoot;
    const targetCkptId = checkpointId || targetSession?.checkpointId;

    const res = await this.gitCheckpointService.rollbackCheckpoint(targetRoot, targetCkptId);

    this.emitEvent('checkpoint:restored', {
      checkpointId: targetCkptId || '',
      sessionId,
      success: res.success,
      message: res.message,
    });

    if (res.success && targetSession) {
      targetSession.codeModified = false;
      targetSession.hasModifiedCodeInTask = false;
      targetSession.modifiedFiles.clear();
      if (targetSession.isWorktree) {
        targetSession.isWorktree = false;
        targetSession.workspaceRoot = targetRoot;
      }
    }

    return res;
  }

  private recordVerificationReport(report: VerificationReport): void {
    this.latestVerificationReports.set(path.resolve(report.workspaceRoot), report);
  }

  /**
   * Run unified multi-stage verification pipeline (typecheck -> lint -> build -> test)
   */
  public async runVerification(
    workspaceRoot?: string,
    options?: Omit<RunVerificationOptions, 'workspaceRoot'>,
  ): Promise<VerificationReport> {
    const targetRoot = path.resolve(workspaceRoot || this.workspaceRoot);
    const report = await VerificationRunner.runPipeline({
      ...options,
      workspaceRoot: targetRoot,
      osSandboxConfig: options?.osSandboxConfig ?? this.getOsSandboxConfig(),
      executeTerminalCommand:
        options?.executeTerminalCommand ?? this.executeTerminalCommand,
    });
    this.recordVerificationReport(report);
    return report;
  }

  /**
   * Get the latest verification report for a workspace root
   */
  public getLatestVerificationReport(workspaceRoot?: string): VerificationReport | null {
    const targetRoot = path.resolve(workspaceRoot || this.workspaceRoot);
    return this.latestVerificationReports.get(targetRoot) ?? null;
  }

  /**
   * Merge isolated Worktree changes back into main workspace branch
   */
  public async mergeWorktree(
    sessionId: string,
    commitMessage?: string,
    options?: {
      verifyBeforeMerge?: boolean;
      force?: boolean;
      stages?: VerificationStageName[];
    },
  ): Promise<WorktreeMergeResult> {
    const targetSession = this.tasksBySession.get(sessionId);
    const targetRoot = targetSession?.mainWorkspaceRoot || this.workspaceRoot;

    const activeWorktree = this.gitCheckpointService.getActiveWorktree(sessionId);
    const worktreePath =
      activeWorktree?.worktreePath ||
      (targetSession?.isWorktree ? targetSession.workspaceRoot : undefined);

    let scopeWarning: string | undefined;
    if (targetSession && hasActiveFileScope(targetSession.fileScopePolicy)) {
      try {
        const scopeAudit = await auditAndRevertOutOfScopeChanges({
          workspaceRoot: worktreePath || targetRoot,
          policy: targetSession.fileScopePolicy,
          gitCheckpointService: this.gitCheckpointService,
          baselineChangedFiles: targetSession.baselineChangedFiles,
        });
        scopeWarning = formatScopeViolationWarning(scopeAudit);
      } catch {
        // Non-fatal if git audit fails
      }
    }

    let verificationReport: VerificationReport | undefined;
    if (
      options?.verifyBeforeMerge !== false &&
      options?.force !== true &&
      worktreePath
    ) {
      verificationReport = await this.runVerification(worktreePath, {
        stages: options?.stages,
        failFast: true,
      });
      if (!verificationReport.passed) {
        const failedStageLabel = verificationReport.failedStage || 'unknown';
        const failedSummary = verificationReport.stages.find(
          (s) => s.status === 'failed',
        )?.errorSummary;
        return {
          success: false,
          blockedByVerification: true,
          verificationReport,
          message: `合併前統一驗證未通過（失敗階段: ${failedStageLabel}），已阻擋 Worktree 合併。${failedSummary ? `\n${failedSummary}` : ''}${scopeWarning ? `\n\n${scopeWarning}` : ''}`,
        };
      }
    }

    const res = await this.gitCheckpointService.mergeWorktree(targetRoot, sessionId, commitMessage);

    if (res.success && targetSession) {
      targetSession.isWorktree = false;
      targetSession.workspaceRoot = targetRoot;
    }

    this.emitEvent('worktree:status', {
      sessionId,
      isWorktree: false,
      merged: res.success,
    });

    const finalRes = scopeWarning ? { ...res, message: `${res.message}\n\n${scopeWarning}` } : res;
    return verificationReport ? { ...finalRes, verificationReport } : finalRes;
  }

  /**
   * Discard isolated Worktree without touching main workspace
   */
  public async discardWorktree(
    sessionId: string,
  ): Promise<{ success: boolean; message: string }> {
    const targetSession = this.tasksBySession.get(sessionId);
    const targetRoot = targetSession?.mainWorkspaceRoot || this.workspaceRoot;

    const res = await this.gitCheckpointService.discardWorktree(targetRoot, sessionId);

    if (res.success && targetSession) {
      targetSession.codeModified = false;
      targetSession.hasModifiedCodeInTask = false;
      targetSession.modifiedFiles.clear();
      targetSession.isWorktree = false;
      targetSession.workspaceRoot = targetRoot;
    }

    this.emitEvent('worktree:status', {
      sessionId,
      isWorktree: false,
      discarded: res.success,
    });

    return res;
  }

  /**
   * List Git branches for the current workspace or custom root
   */
  public async listBranches(workspaceRoot?: string): Promise<GitBranchesResponse> {
    return this.gitCheckpointService.listBranches(workspaceRoot || this.workspaceRoot);
  }

  /**
   * Switch Git branch for current workspace or custom root
   */
  public async switchBranch(
    branchName: string,
    options?: { workspaceRoot?: string; create?: boolean },
  ): Promise<GitBranchSwitchResult> {
    const root = options?.workspaceRoot || this.workspaceRoot;
    return this.gitCheckpointService.switchBranch(root, branchName, {
      create: options?.create,
    });
  }

  /**
   * List working tree changed files and diff stats
   */
  public async getWorkingTreeChanges(
    workspaceRoot?: string,
  ): Promise<GitWorkingTreeChangesResponse> {
    return this.gitCheckpointService.getWorkingTreeChanges(workspaceRoot || this.workspaceRoot);
  }

  /**
   * Retrieve HEAD vs working tree file contents for Diff Viewer
   */
  public async getFileDiffContents(
    filePath: string,
    workspaceRoot?: string,
  ): Promise<FileDiff> {
    return this.gitCheckpointService.getFileDiffContents(
      workspaceRoot || this.workspaceRoot,
      filePath,
    );
  }

  /**
   * Revert a single file back to HEAD (or remove if untracked)
   */
  public async revertSingleFile(
    filePath: string,
    workspaceRoot?: string,
  ): Promise<GitFileRevertResult> {
    return this.gitCheckpointService.revertSingleFile(
      workspaceRoot || this.workspaceRoot,
      filePath,
    );
  }

  /**
   * Get all checkpoints for a workspace
   */
  public getCheckpoints(workspaceRoot?: string): CheckpointInfo[] {
    return this.gitCheckpointService.getCheckpoints(workspaceRoot || this.workspaceRoot);
  }

  /**
   * Get active worktree status for a session
   */
  public getActiveWorktree(sessionId: string): WorktreeStatusInfo | null {
    return this.gitCheckpointService.getActiveWorktree(sessionId);
  }

  /**
   * Prune checkpoints and clean up stale worktree branches
   */
  public async pruneCheckpointsAndBranches(
    workspaceRoot?: string,
    maxRetained?: number,
  ): Promise<{ deletedCheckpoints: number; deletedBranches: number }> {
    const root = workspaceRoot || this.workspaceRoot;
    const deletedCheckpoints = await this.gitCheckpointService.pruneCheckpoints(root, {
      maxRetained: maxRetained ?? this.gitCheckpointService.maxRetainedCheckpoints,
    });
    const staleBranches = await this.gitCheckpointService.pruneStaleBranches(root);
    this.emitEvent('checkpoint:pruned', {
      deletedCheckpoints,
      deletedBranches: staleBranches.length,
    });
    return {
      deletedCheckpoints,
      deletedBranches: staleBranches.length,
    };
  }

  /**
   * Delete all checkpoints and git artifacts associated with a session
   */
  public async deleteSessionGitArtifacts(
    sessionId: string,
    workspaceRoot?: string,
  ): Promise<{ deletedCheckpoints: number; deletedBranches: number }> {
    const root = workspaceRoot || this.workspaceRoot;
    const { deletedCheckpoints, deletedBranches } =
      await this.gitCheckpointService.deleteSessionCheckpoints(root, sessionId);
    return {
      deletedCheckpoints,
      deletedBranches: deletedBranches.length,
    };
  }
}
