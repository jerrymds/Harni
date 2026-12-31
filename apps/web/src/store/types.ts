import type {
  AgentMode,
  AgentSkill,
  AgentStatus,
  AnthropicAuthInfo,
  AppLocale,
  ApproveAutomationGrantInput,
  AutomationDraft,
  AutomationExportPayload,
  AutomationRunRecord,
  AutomationScope,
  AutomationWithHistory,
  ChatMessage,
  CreateAutomationInput,
  UpdateAutomationInput,
  ChatSession,
  CreateMemoryInput,
  EpisodicRecallItem,
  FileAttachment,
  FileDiff,
  FileNode,
  GitBranchInfo,
  GoogleAuthInfo,
  LLMProviderType,
  McpAppDescriptor,
  McpAppToolCallResult,
  MemoryCategory,
  MemoryEmbeddingProvider,
  MemoryEmbeddingPublicConfig,
  MemoryItem,
  MemoryLearningMode,
  MemoryPromoteResult,
  MemoryPromoteTarget,
  MemoryReflectionModelConfig,
  MemoryScope,
  MemorySettingsResponse,
  MemoryStalenessReport,
  MemoryStats,
  ModelInfo,
  ModelQuotaItem,
  ModelQuotaPool,
  ModelQuotaResponse,
  OpenAIAuthInfo,
  QuestionPrompt,
  ScheduleInfo,
  SessionChangedFile,
  SubagentInstanceInfo,
  SubagentModelTier,
  SwarmBoardState,
  SwarmMessage,
  SwarmPlanOverview,
  TaskUsageBreakdown,
  ThinkingDepth,
  TokenUsage,
  ToolCallRequest,
  UpdateMemoryInput,
  UsageLayerSummary,
  WakeupEventInfo,
  WorkspaceFolder,
  WorkspaceInfo,
  WorkflowPluginMetadata,
} from '@harni/types';

export type {
  AgentMode,
  AgentSkill,
  AgentStatus,
  AnthropicAuthInfo,
  AppLocale,
  ChatMessage,
  ChatSession,
  CreateMemoryInput,
  FileAttachment,
  FileDiff,
  FileNode,
  GitBranchInfo,
  GoogleAuthInfo,
  LLMProviderType,
  McpAppDescriptor,
  McpAppToolCallResult,
  MemoryCategory,
  MemoryEmbeddingProvider,
  MemoryEmbeddingPublicConfig,
  MemoryItem,
  MemoryLearningMode,
  MemoryPromoteResult,
  MemoryPromoteTarget,
  MemoryReflectionModelConfig,
  MemoryScope,
  MemorySettingsResponse,
  MemoryStalenessReport,
  MemoryStats,
  ModelInfo,
  OpenAIAuthInfo,
  QuestionPrompt,
  ScheduleInfo,
  SessionChangedFile,
  SubagentInstanceInfo,
  SubagentModelTier,
  SwarmBoardState,
  SwarmMessage,
  SwarmPlanOverview,
  TaskUsageBreakdown,
  ThinkingDepth,
  TokenUsage,
  ToolCallRequest,
  UpdateMemoryInput,
  UsageLayerSummary,
  WakeupEventInfo,
  WorkspaceFolder,
  WorkspaceInfo,
};

export interface SwarmAlertItem {
  id: string;
  type: 'quota' | 'stall';
  sessionId: string;
  message: string;
  timestamp: number;
  memberName?: string;
  subagentId?: string;
  model?: string;
  idleMs?: number;
  headSeq?: number;
}

export interface SendPromptOptions {
  subagentsEnabled?: boolean;
}

export interface QueuedPromptItem {
  id: string;
  prompt: string;
  contextFiles?: string[];
  attachments?: FileAttachment[];
  options?: SendPromptOptions;
  createdAt: number;
}

export type WorkspaceViewMode = 'chat' | 'orchestrator' | 'automations' | 'mcp-app';

export interface ActiveAuxMcpAppState {
  appId: string;
  serverName: string;
  toolName: string;
  resourceUri: string;
  title?: string;
  toolInput?: Record<string, unknown>;
  initialToolResult?: McpAppToolCallResult;
  autoInvokeEntrypoint?: boolean;
  updateSeq: number;
}

export interface ChatSliceState {
  status: AgentStatus;
  sessions: ChatSession[];
  currentSessionId: string;
  messages: ChatMessage[];
  activeThinking: string;
  pendingApproval: ToolCallRequest | null;
  pendingQuestion: QuestionPrompt | null;
  tokenUsage: TokenUsage;
  usageBreakdown: TaskUsageBreakdown | null;
  selectedMode: AgentMode;
  selectedProvider: LLMProviderType;
  selectedModel: string;
  availableModels: Record<string, ModelInfo[]>;
  isLoadingModels: boolean;
  subagents: Record<string, SubagentInstanceInfo[]>;
  activeWorkspaceView: WorkspaceViewMode;
  sessionChangedFiles: Record<string, SessionChangedFile[]>;
  swarmBoards: Record<string, SwarmBoardState>;
  swarmAlerts: Record<string, SwarmAlertItem[]>;
  sessionSchedules: Record<string, ScheduleInfo[]>;
  wakeupLogs: Record<string, WakeupEventInfo[]>;
  queuedPrompts: Record<string, QueuedPromptItem[]>;
}

export interface ChatSliceActions {
  sendPrompt: (
    prompt: string,
    contextFiles?: string[],
    attachments?: FileAttachment[],
    options?: SendPromptOptions,
  ) => void;
  enqueuePrompt: (sessionId: string, item: Omit<QueuedPromptItem, 'id' | 'createdAt'>) => void;
  removeQueuedPrompt: (sessionId: string, id: string) => void;
  updateQueuedPrompt: (sessionId: string, id: string, prompt: string) => void;
  clearQueuedPrompts: (sessionId: string) => void;
  flushNextQueuedPrompt: (sessionId: string) => void;
  newSession: (folderId?: string) => void;
  switchSession: (sessionId: string) => void;
  deleteSession: (sessionId: string) => void;
  renameSession: (sessionId: string, title: string) => void;
  togglePinSession: (sessionId: string) => void;
  moveSessionToFolder: (sessionId: string, targetFolderId: string) => void;
  clearMessages: () => void;
  editAndResendFromMessage: (
    messageId: string,
    newPrompt: string,
    options?: { rollbackCheckpointId?: string },
  ) => Promise<void>;
  forkSessionFromMessage: (messageId: string) => void;
  compactSession: () => void;
  cancelTask: () => void;
  cancelTaskForSession: (sessionId: string) => void;
  approveTool: (toolCallId: string, approved: boolean, feedback?: string) => void;
  approveToolForSession: (sessionId: string, toolCallId: string, approved: boolean, feedback?: string) => void;
  answerQuestion: (toolCallId: string, answers: string[], customInput?: string) => void;
  answerQuestionForSession: (sessionId: string, toolCallId: string, answers: string[], customInput?: string) => void;
  setMode: (mode: AgentMode) => void;
  setProvider: (provider: LLMProviderType) => void;
  setModel: (model: string) => void;
  fetchModels: (provider?: LLMProviderType, apiKey?: string, baseURL?: string) => Promise<void>;
  killSubagent: (subagentId: string) => void;
  killSubagentForSession: (sessionId: string, subagentId: string) => void;
  setActiveWorkspaceView: (view: WorkspaceViewMode) => void;
  openChangedFile: (sessionId: string, filePath: string) => void;
  postSwarmMessage: (sessionId: string, content: string, channel?: string) => void;
  switchSwarmMemberModel: (sessionId: string, name: string, model: string) => void;
  manageSwarmWorktree: (
    sessionId: string,
    subagentId: string,
    action: 'merge' | 'discard',
    commitMessage?: string,
  ) => void;
  updateSwarmPlan: (sessionId: string, plan: SwarmPlanOverview) => void;
  dismissSwarmAlert: (sessionId: string, alertId: string) => void;
}

export type ChatSlice = ChatSliceState & ChatSliceActions;

export interface WorkspaceSliceState {
  connected: boolean;
  folders: WorkspaceFolder[];
  activeFolderId: string;
  fileTree: FileNode[];
  workspaceInfo: WorkspaceInfo | null;
  activeFile: { path: string; content: string } | null;
  activeDiff: FileDiff | null;
  isDocumentViewerOpen: boolean;
  documentViewerWidth: number;
  drawerActiveTab: 'editor' | 'mcp-app';
  mcpApps: McpAppDescriptor[];
  isLoadingMcpApps: boolean;
  activeGlobalMcpAppId: string | null;
  activeAuxMcpApp: ActiveAuxMcpAppState | null;
  isDiffReviewOpen: boolean;
  diffReviewTargetPath: string | null;
  isCommandPaletteOpen: boolean;
  skills: AgentSkill[];
  isLoadingSkills: boolean;
  fileDiagnostics: Record<string, import('@harni/types').FileDiagnostic[]>;
  checkpoints: import('@harni/types').CheckpointInfo[];
  branches: GitBranchInfo[];
  currentBranch: string;
  isLoadingBranches: boolean;
  isSwitchingBranch: boolean;
  activeWorktrees: Record<string, { isWorktree: boolean; branch?: string; path?: string }>;
  isRevertingCheckpoint: boolean;
  ws: WebSocket | null;
  onTerminalDataCallback: ((data: string) => void) | null;
}

export interface WorkspaceSliceActions {
  connect: (url?: string, options?: { isReconnect?: boolean }) => void;
  createFolder: (name: string, path?: string) => string;
  renameFolder: (folderId: string, name: string) => void;
  deleteFolder: (folderId: string) => void;
  updateFolderPath: (folderId: string, path: string) => void;
  setActiveFolder: (folderId: string) => void;
  syncActiveWorkspace: (targetFolderId?: string) => void;
  toggleFolderCollapse: (folderId: string) => void;
  loadDirectory: (path: string) => void;
  openFile: (path: string) => void;
  saveActiveFile: (content: string) => void;
  closeActiveFile: () => void;
  setActiveDiff: (diff: FileDiff | null) => void;
  setDocumentViewerOpen: (open: boolean) => void;
  setDocumentViewerWidth: (width: number) => void;
  setDrawerActiveTab: (tab: 'editor' | 'mcp-app') => void;
  fetchMcpApps: () => Promise<void>;
  openGlobalMcpApp: (appId: string) => void;
  openAuxMcpApp: (app: Omit<ActiveAuxMcpAppState, 'updateSeq'>) => void;
  closeAuxMcpApp: () => void;
  setDiffReviewOpen: (open: boolean) => void;
  setDiffReviewTargetPath: (path: string | null) => void;
  openDiffReviewForTarget: (worktreePath?: string | null) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  fetchSkills: (refresh?: boolean) => Promise<void>;
  rollbackCheckpoint: (sessionId?: string, checkpointId?: string) => Promise<boolean>;
  mergeWorktree: (sessionId: string, commitMessage?: string) => Promise<boolean>;
  discardWorktree: (sessionId: string) => Promise<boolean>;
  fetchCheckpoints: (workspaceRoot?: string) => Promise<void>;
  pruneCheckpoints: (maxRetained?: number) => Promise<void>;
  fetchBranches: (workspaceRoot?: string) => Promise<void>;
  switchBranch: (
    branchName: string,
    options?: { create?: boolean; workspaceRoot?: string },
  ) => Promise<{ success: boolean; message?: string }>;
  sendTerminalInput: (data: string) => void;
  resizeTerminal: (cols: number, rows: number) => void;
  registerTerminalDataCallback: (cb: ((data: string) => void) | null) => void;
}

export type WorkspaceSlice = WorkspaceSliceState & WorkspaceSliceActions;

export interface SettingsSliceState {
  thinkingDepth: ThinkingDepth;
  autoApprove: boolean;
  customApiKey: string;
  customBaseUrl: string;
  providerBaseUrls: Record<string, string>;
  customProviderName: string;
  customProviders: import('@harni/types').LLMProviderConfig[];
  isSettingsOpen: boolean;
  settingsInitialTab: string | null;
  theme: string;
  locale: AppLocale;
  fontSize: string;
  codeFont: string;
  compactMode: boolean;
  notificationsEnabled: boolean;
  notificationSoundEnabled: boolean;
  notifyOnlyWhenHidden: boolean;
  mcpEnabled: boolean;
  mcpConfig: string;
  serverAuthToken: string;
  autoTestEnabled: boolean;
  autoTestCommand: string;
  gitCheckpointEnabled: boolean;
  worktreeIsolationEnabled: boolean;
  subagentsEnabled: boolean;
  subagentModelTierMaps: Record<string, Partial<Record<SubagentModelTier, string>>>;
  strictOrchestration: boolean;
  localOnlyMode: boolean;
  contextWindow: number | null;
  modelContextWindows: Record<string, number>;
  quotaInfo: ModelQuotaResponse | null;
  isLoadingQuota: boolean;
  workflowPlugins: WorkflowPluginMetadata[];
  isLoadingPlugins: boolean;
}

export interface SettingsSliceActions {
  setThinkingDepth: (depth: ThinkingDepth) => void;
  setAutoApprove: (enabled: boolean) => void;
  setCustomApiKey: (key: string) => void;
  setCustomBaseUrl: (url: string) => void;
  setProviderBaseUrl: (provider: string, url: string) => void;
  setCustomProviderName: (name: string) => void;
  setCustomProviders: (providers: import('@harni/types').LLMProviderConfig[]) => void;
  upsertCustomProvider: (provider: import('@harni/types').LLMProviderConfig) => void;
  deleteCustomProvider: (providerId: string) => void;
  setTheme: (theme: string) => void;
  setLocale: (locale: AppLocale) => void;
  setFontSize: (size: string) => void;
  setCodeFont: (font: string) => void;
  setCompactMode: (compact: boolean) => void;
  setNotificationsEnabled: (enabled: boolean) => void;
  setNotificationSoundEnabled: (enabled: boolean) => void;
  setNotifyOnlyWhenHidden: (onlyWhenHidden: boolean) => void;
  setServerAuthToken: (token: string) => void;
  setMcpEnabled: (enabled: boolean) => void;
  setMcpConfig: (config: string) => void;
  setAutoTestEnabled: (enabled: boolean) => void;
  setAutoTestCommand: (cmd: string) => void;
  setGitCheckpointEnabled: (enabled: boolean) => void;
  setWorktreeIsolationEnabled: (enabled: boolean) => void;
  setSubagentsEnabled: (enabled: boolean) => void;
  setSubagentModelTierMap: (
    provider: string,
    tierMap: Partial<Record<SubagentModelTier, string>>,
  ) => void;
  setStrictOrchestration: (enabled: boolean) => void;
  setLocalOnlyMode: (enabled: boolean) => void;
  setContextWindow: (contextWindow: number | null) => void;
  setModelContextWindow: (modelId: string, contextWindow: number | null) => void;
  setSettingsOpen: (open: boolean) => void;
  openSettingsTab: (tab: string) => void;
  fetchModelQuota: (provider?: LLMProviderType, forceRefresh?: boolean) => Promise<ModelQuotaResponse | null>;
  fetchWorkflowPlugins: () => Promise<void>;
  toggleWorkflowPlugin: (id: string, enabled: boolean) => Promise<void>;
}

export type SettingsSlice = SettingsSliceState & SettingsSliceActions;

export interface AuthSliceState {
  credentials: Record<string, { configured: boolean; maskedKey?: string }>;
  googleAuthInfo: GoogleAuthInfo | null;
  anthropicAuthInfo: AnthropicAuthInfo | null;
  openaiAuthInfo: OpenAIAuthInfo | null;
}

export interface AuthSliceActions {
  initFromDB: () => Promise<void>;
  fetchCredentials: () => Promise<void>;
  saveCredential: (provider: string, apiKey: string) => Promise<void>;
  deleteCredential: (provider: string) => Promise<void>;
  fetchGoogleAuthStatus: () => Promise<void>;
  saveGoogleConfig: (clientId?: string, clientSecret?: string) => Promise<boolean>;
  loginWithGoogle: (email?: string, name?: string) => Promise<boolean>;
  logoutGoogle: () => Promise<void>;
  fetchAnthropicAuthStatus: () => Promise<void>;
  startAnthropicLogin: () => Promise<boolean>;
  submitAnthropicCode: (code: string) => Promise<{ ok: boolean; error?: string }>;
  logoutAnthropic: () => Promise<void>;
  fetchOpenAIAuthStatus: () => Promise<void>;
  loginWithOpenAI: () => Promise<boolean>;
  logoutOpenAI: () => Promise<void>;
}

export type AuthSlice = AuthSliceState & AuthSliceActions;

export interface MemorySliceState {
  memories: MemoryItem[];
  memoryTotal: number;
  memoryStats: MemoryStats;
  isLoadingMemories: boolean;
  memoryError: string | null;
  memoryLearningMode: MemoryLearningMode;
  isSavingMemorySettings: boolean;
  memoryEmbeddingConfig: MemoryEmbeddingPublicConfig;
  memoryReflectionModel: MemoryReflectionModelConfig;
  isCheckingStaleness: boolean;
  isReindexingEmbeddings: boolean;
  lastStalenessReport: MemoryStalenessReport | null;
  recentLearnedMemories: Array<{
    id: string;
    title: string;
    category: MemoryCategory;
    scope: MemoryScope;
    source?: string;
    receivedAt: number;
  }>;
  memoryEpisodes: EpisodicRecallItem[];
  isSearchingEpisodes: boolean;
}

export interface MemorySliceActions {
  fetchMemories: (filters?: {
    query?: string;
    scope?: MemoryScope | 'all';
    category?: MemoryCategory | '';
    pinnedOnly?: boolean;
    workspaceRoot?: string;
    offset?: number;
    limit?: number;
    append?: boolean;
  }) => Promise<void>;
  createMemory: (input: CreateMemoryInput) => Promise<MemoryItem | null>;
  updateMemory: (id: string, patch: UpdateMemoryInput) => Promise<MemoryItem | null>;
  deleteMemory: (id: string) => Promise<boolean>;
  togglePinMemory: (id: string, pinned: boolean) => Promise<MemoryItem | null>;
  fetchMemorySettings: () => Promise<void>;
  setMemoryLearningMode: (mode: MemoryLearningMode) => Promise<boolean>;
  updateMemoryEmbeddingConfig: (config: {
    enabled: boolean;
    provider: MemoryEmbeddingProvider;
    baseURL: string;
    model: string;
    apiKey?: string;
  }) => Promise<boolean>;
  updateMemoryReflectionModel: (config: MemoryReflectionModelConfig) => Promise<boolean>;
  reindexMemoryEmbeddings: () => Promise<{ indexedCount: number; failedCount: number } | null>;
  checkMemoryStaleness: () => Promise<MemoryStalenessReport | null>;
  verifyMemory: (id: string) => Promise<MemoryItem | null>;
  promoteMemory: (id: string, target: MemoryPromoteTarget) => Promise<MemoryPromoteResult | null>;
  handleMemoryLearned: (payload: {
    memories: Array<Pick<MemoryItem, 'id' | 'title' | 'category' | 'scope' | 'source'> | MemoryItem>;
    sessionId?: string;
  }) => void;
  dismissRecentLearnedMemories: () => void;
  searchMemoryEpisodes: (query: string) => Promise<void>;
  clearMemoryEpisodes: () => void;
}

export type MemorySlice = MemorySliceState & MemorySliceActions;

export type AutomationSubTab = 'overview' | 'events' | 'templates' | 'cost' | 'notifications';

export interface AutomationSliceState {
  automations: AutomationWithHistory[];
  selectedAutomationId: string | null;
  automationActiveSubTab: AutomationSubTab;
  isLoadingAutomations: boolean;
  isRunningAutomationId: string | null;
  isDraftingAutomation: boolean;
  automationError: string | null;
  automationModalOpen: boolean;
  automationEditingId: string | null;
  automationDraft: AutomationDraft | null;
  automationTemplateForModal: import('@harni/types').AutomationTemplate | null;
  automationTemplates: import('@harni/types').AutomationTemplate[];
  automationRunsFiltered: import('@harni/types').AutomationRunWithMeta[];
  automationCostOverview: import('@harni/types').AutomationCostOverview | null;
  automationNotificationSettings: import('@harni/types').AutomationNotificationSettings | null;
  automationNotificationDeliveries: import('@harni/types').AutomationNotificationDeliveryRecord[];
  automationLiveNotifications: import('@harni/types').AutomationNotificationPayload[];
  automationAgentBoardStatus: import('@harni/types').AutomationAgentBoardGlobalStatus | null;
  automationAgentBoardCatalog: import('@harni/types').AutomationAgentBoardCatalog | null;
  automationTriggerEvents: import('@harni/types').AutomationTriggerAuditRecord[];
  automationConditionOverview: import('@harni/types').AutomationConditionOverview | null;
  automationDaemonStatus: import('@harni/types').AutomationDaemonStatus | null;
}

export interface AutomationSliceActions {
  fetchAutomations: (options?: { scope?: AutomationScope; workspaceRoot?: string }) => Promise<void>;
  setSelectedAutomationId: (id: string | null) => void;
  setAutomationActiveSubTab: (tab: AutomationSubTab) => void;
  openAutomationCreateModal: (draft?: AutomationDraft | null) => void;
  openAutomationTemplateModal: (template: import('@harni/types').AutomationTemplate) => void;
  openAutomationEditModal: (id: string) => void;
  closeAutomationModal: () => void;
  draftAutomationFromNL: (input: string, timezone?: string) => Promise<AutomationDraft | null>;
  createAutomation: (input: CreateAutomationInput) => Promise<AutomationWithHistory | null>;
  createAutomationFromTemplate: (
    input: import('@harni/types').ApplyAutomationTemplateInput,
  ) => Promise<AutomationWithHistory | null>;
  updateAutomation: (id: string, patch: UpdateAutomationInput) => Promise<AutomationWithHistory | null>;
  deleteAutomation: (id: string) => Promise<boolean>;
  toggleAutomationEnabled: (id: string, enabled: boolean) => Promise<AutomationWithHistory | null>;
  runAutomationNow: (
    id: string,
    mode?: 'trial' | 'strict',
  ) => Promise<{ run: AutomationRunRecord; automation: AutomationWithHistory } | null>;
  approveAutomationGrants: (
    id: string,
    grants: ApproveAutomationGrantInput[],
  ) => Promise<AutomationWithHistory | null>;
  revokeAutomationGrant: (id: string, grantId: string) => Promise<AutomationWithHistory | null>;
  acceptAutomationRunDiff: (
    automationId: string,
    runId: string,
    options?: { commitMessage?: string; force?: boolean },
  ) => Promise<boolean>;
  discardAutomationRunDiff: (automationId: string, runId: string) => Promise<boolean>;
  exportAutomationsJson: (
    scope: AutomationScope,
    workspaceRoot?: string,
  ) => Promise<AutomationExportPayload | null>;
  fetchAutomationTemplates: () => Promise<void>;
  fetchFilteredAutomationRuns: (
    filter?: import('@harni/types').ListAutomationRunsFilter,
  ) => Promise<void>;
  fetchAutomationCostOverview: (options?: {
    scope?: AutomationScope;
    workspaceRoot?: string;
  }) => Promise<void>;
  fetchAutomationNotificationSettings: () => Promise<void>;
  updateAutomationNotificationSettings: (patch: {
    desktopEnabled?: boolean;
    desktopEvents?: import('@harni/types').AutomationNotificationEventType[];
    webhookEnabled?: boolean;
  }) => Promise<void>;
  createAutomationWebhook: (
    input: import('@harni/types').CreateAutomationWebhookInput,
  ) => Promise<import('@harni/types').AutomationWebhookTarget | null>;
  updateAutomationWebhook: (
    webhookId: string,
    patch: import('@harni/types').UpdateAutomationWebhookInput,
  ) => Promise<import('@harni/types').AutomationWebhookTarget | null>;
  deleteAutomationWebhook: (webhookId: string) => Promise<boolean>;
  testAutomationWebhook: (
    webhookId: string,
  ) => Promise<import('@harni/types').AutomationNotificationDeliveryRecord | null>;
  fetchAutomationNotificationDeliveries: (options?: {
    automationId?: string;
    channel?: 'desktop' | 'webhook';
    status?: 'sent' | 'failed' | 'skipped';
    limit?: number;
  }) => Promise<void>;
  fetchAutomationAgentBoardStatus: () => Promise<void>;
  updateAutomationAgentBoardConfig: (input: {
    defaultEndpointUrl?: string | null;
    token?: string;
    clearToken?: boolean;
  }) => Promise<void>;
  discoverAutomationAgentBoard: (options?: {
    transport?: import('@harni/types').AutomationAgentBoardTransport;
    mcpServerName?: string;
    endpointUrl?: string;
  }) => Promise<void>;
  dismissAutomationLiveNotification: (notificationId: string) => void;
  fetchAutomationTriggerEvents: (filter?: {
    automationId?: string;
    kind?: import('@harni/types').AutomationEventTriggerKind;
    outcome?: import('@harni/types').AutomationTriggerEventOutcome;
    limit?: number;
  }) => Promise<void>;
  fetchAutomationConditionOverview: (options?: {
    scope?: AutomationScope;
    workspaceRoot?: string;
  }) => Promise<void>;
  fetchAutomationDaemonStatus: () => Promise<void>;
  dispatchAutomationEvent: (
    payload: import('@harni/types').AutomationInboundEvent & {
      automationId?: string;
      workspaceRoot?: string;
    },
  ) => Promise<Array<{
    automationId?: string;
    auditRecord: import('@harni/types').AutomationTriggerAuditRecord;
    run?: AutomationRunRecord;
  }> | null>;
  setAutomationInboundSecret: (
    id: string,
    secret: string,
  ) => Promise<AutomationWithHistory | null>;
  clearAutomationInboundSecret: (id: string) => Promise<AutomationWithHistory | null>;
  handleAutomationTriggerEvent: (
    record: import('@harni/types').AutomationTriggerAuditRecord,
  ) => void;
  handleAutomationUpdated: (automation: AutomationWithHistory) => void;
  handleAutomationDeleted: (automationId: string) => void;
  handleAutomationRunStarted: (automationId: string, run: AutomationRunRecord) => void;
  handleAutomationRunCompleted: (
    automationId: string,
    run: AutomationRunRecord,
    automation: AutomationWithHistory,
  ) => void;
  handleAutomationDraft: (draft: AutomationDraft) => void;
  handleAutomationNotification: (payload: {
    notification: import('@harni/types').AutomationNotificationPayload;
    delivery?: import('@harni/types').AutomationNotificationDeliveryRecord;
    desktopEnabled: boolean;
  }) => void;
}

export type AutomationSlice = AutomationSliceState & AutomationSliceActions;

export type AgentStoreState = ChatSlice &
  WorkspaceSlice &
  SettingsSlice &
  AuthSlice &
  MemorySlice &
  AutomationSlice;
