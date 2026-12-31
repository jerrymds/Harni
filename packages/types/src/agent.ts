import type { ToolResultMcpUi } from './mcpApps.js';

/**
 * Agent lifecycle and execution states
 */
export type AgentStatus =
  | 'idle'
  | 'planning'
  | 'thinking'
  | 'streaming'
  | 'tool_request'
  | 'waiting_approval'
  | 'waiting_user_input'
  | 'executing_tool'
  | 'testing'
  | 'completed'
  | 'error'
  | 'cancelled';

/**
 * Message roles supported by the Agent loop
 */
export type MessageRole = 'user' | 'assistant' | 'system' | 'tool';

/**
 * Underlying API wire protocol used by an LLM Provider
 */
export type LLMProviderProtocol =
  | 'openai-compatible'
  | 'anthropic'
  | 'ollama'
  | 'antigravity'
  | 'cline';

/**
 * Built-in LLM Provider identifiers
 */
export type BuiltinLLMProviderType =
  | 'anthropic'
  | 'openai'
  | 'antigravity'
  | 'gemini'
  | 'ollama'
  | 'openrouter'
  | 'opencode'
  | 'custom';

/**
 * Supported LLM Providers (supports built-in providers as well as dynamic/custom provider IDs)
 */
export type LLMProviderType = BuiltinLLMProviderType | (string & {});

/**
 * Dynamic LLM Provider definition for the Provider Registry & Preset Marketplace
 */
export interface LLMProviderConfig {
  id: string;
  name: string;
  icon: string;
  description: string;
  protocol: LLMProviderProtocol;
  defaultBaseUrl: string;
  defaultModel: string;
  apiKeyPlaceholder?: string;
  requiresApiKey?: boolean;
  isBuiltin?: boolean;
  enabled?: boolean;
  badge?: string;
  category?: 'official' | 'aggregator' | 'cloud' | 'local' | 'custom';
  docUrl?: string;
}

/**
 * Google / Antigravity Authentication Status
 */
export interface GoogleAuthInfo {
  authenticated: boolean;
  email?: string;
  name?: string;
  picture?: string;
  authenticatedAt?: number;
  clientId?: string;
  hasClientSecret?: boolean;
}

/**
 * Anthropic / Claude (Pro/Max subscription) OAuth Authentication Status
 */
export interface AnthropicAuthInfo {
  authenticated: boolean;
  email?: string;
  organization?: string;
  plan?: string;
  authenticatedAt?: number;
}

/** OpenAI / ChatGPT Plus subscription OAuth Authentication Status */
export interface OpenAIAuthInfo {
  authenticated: boolean;
  email?: string;
  plan?: string;
  authenticatedAt?: number;
}

/**
 * Agent Mode
 * - 'code': Full-capability development and multi-agent orchestration mode (default)
 * - 'ask': Strictly read-only Q&A and codebase analysis mode
 * - 'custom': Internal mode used by isolated subagent instances
 */
export type AgentMode = 'code' | 'ask' | 'custom';

export type UserAgentMode = 'code' | 'ask';

export const USER_AGENT_MODES: readonly UserAgentMode[] = ['code', 'ask'] as const;

/**
 * Normalizes any persisted or incoming mode value (including legacy 'architect' / 'test')
 * into a supported user-facing mode ('code' | 'ask').
 */
export function normalizeAgentMode(mode?: string | null): UserAgentMode {
  return mode === 'ask' ? 'ask' : 'code';
}

/**
 * Model reasoning / thinking depth level
 */
export type ThinkingDepth = 'off' | 'low' | 'medium' | 'high' | 'ultra';

/**
 * Antigravity Bridge Execution Mode
 * @deprecated Direct mode has been removed; Antigravity now runs exclusively in ACP mode.
 */
export type AntigravityExecutionMode = 'acp';

/**
 * Model info structure returned dynamically from API or presets
 */
export interface ModelInfo {
  id: string;
  name: string;
  description?: string;
  contextWindow?: number;
  maxTokens?: number;
  provider?: string;
  isCustom?: boolean;
}

/**
 * Token usage statistics
 */
export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  thoughtSignature?: string;
}

/**
 * API Rate Limit & Quota Information
 */
export interface ModelQuotaItem {
  name: string;
  limitType: 'five_hour' | 'weekly' | 'custom';
  remainingPercent: number;
  resetTime?: string;
  resetTimeFormatted?: string;
}

export interface ModelQuotaPool {
  id: string;
  name: string;
  description?: string;
  isShared?: boolean;
  items: ModelQuotaItem[];
}

export interface ModelQuotaResponse {
  provider: LLMProviderType;
  updatedAt: number;
  pools: ModelQuotaPool[];
  error?: string | null;
}

export interface RateLimitInfo {
  isRateLimit: boolean;
  limitType?: 'RPM' | 'TPM' | 'RPD' | 'QUOTA' | 'RATE_LIMIT';
  model?: string;
  provider?: string;
  retryAfter?: string;
  details?: string;
}

/**
 * Attached file or pasted image payload
 */
export interface FileAttachment {
  id: string;
  name: string;
  size: number;
  type: string;
  dataUrl?: string;
  content?: string;
}

/**
 * Chat message within the task conversation history
 */
export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  attachments?: FileAttachment[];
  name?: string;
  thinking?: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolResult?: {
    toolCallId?: string;
    isError?: boolean;
    output: unknown;
    summary?: string;
    mcpUi?: ToolResultMcpUi;
  };
  rateLimitInfo?: RateLimitInfo;
  timestamp: number;
}

import type { ToolCallRequest } from './tools.js';
import type { FileDiff } from './files.js';
import type { TaskUsageBreakdown } from './usage.js';

/**
 * Verification pipeline stage identifiers
 */
export type VerificationStageName = 'typecheck' | 'lint' | 'build' | 'test';

/**
 * Execution outcome of a single verification stage
 */
export type VerificationStageStatus = 'passed' | 'failed' | 'skipped';

/**
 * Result of a single verification stage execution
 */
export interface VerificationStageResult {
  stage: VerificationStageName;
  status: VerificationStageStatus;
  command?: string;
  exitCode?: number;
  durationMs: number;
  output?: string;
  errorSummary?: string;
}

/**
 * Unified multi-stage verification report
 */
export interface VerificationReport {
  passed: boolean;
  workspaceRoot: string;
  stages: VerificationStageResult[];
  failedStage?: VerificationStageName;
  totalDurationMs: number;
  timestamp: number;
}

/**
 * Worktree merge operation result (with optional verification gate details)
 */
export interface WorktreeMergeResult {
  success: boolean;
  message: string;
  blockedByVerification?: boolean;
  verificationReport?: VerificationReport;
}

/**
 * Configuration for Auto Test-Driven Repair loop
 */
export interface AutoTestConfig {
  enabled?: boolean;
  testCommand?: string;
  maxRetries?: number;
  timeoutMs?: number;
  /** 指定要執行的驗證階段，預設為 ['typecheck', 'lint', 'build', 'test'] */
  stages?: VerificationStageName[];
  /** 各階段自訂指令覆寫 */
  commands?: Partial<Record<VerificationStageName, string>>;
}

/**
 * Real-time Auto Test execution status
 */
export interface AutoTestStatus {
  running: boolean;
  command?: string;
  passed?: boolean;
  retries: number;
  lastError?: string;
  durationMs?: number;
  verificationReport?: VerificationReport;
}

/**
 * Full task state snapshot
 */
export interface TaskState {
  id: string;
  sessionId?: string;
  status: AgentStatus;
  prompt: string;
  currentTurn: number;
  maxTurns: number;
  mode: AgentMode;
  provider: LLMProviderType;
  model: string;
  messages: ChatMessage[];
  tokenUsage: TokenUsage;
  usageBreakdown?: TaskUsageBreakdown;
  autoTestStatus?: AutoTestStatus;
  checkpointId?: string;
  isWorktree?: boolean;
  worktreeBranch?: string;
  worktreePath?: string;
  subagents?: SubagentInstanceInfo[];
  createdAt: number;
  updatedAt: number;
}

/**
 * Workspace project folder
 */
export interface WorkspaceFolder {
  id: string;
  name: string;
  path?: string;
  createdAt: number;
  isCollapsed?: boolean;
  sortOrder?: number;
}

/**
 * Interactive Question Prompt for human clarification
 */
export interface QuestionPrompt {
  toolCallId: string;
  question: string;
  options?: string[];
  isMultiSelect?: boolean;
  allowCustomInput?: boolean;
  subagentId?: string;
  subagentRole?: string;
}

/**
 * Chat conversation session
 */
export interface ChatSession {
  id: string;
  folderId?: string;
  title: string;
  createdAt: number;
  updatedAt?: number;
  messageCount: number;
  mode: AgentMode;
  provider?: LLMProviderType;
  model?: string;
  messages?: ChatMessage[];
  status?: AgentStatus;
  activeThinking?: string;
  pendingApproval?: ToolCallRequest | null;
  pendingQuestion?: QuestionPrompt | null;
  tokenUsage?: TokenUsage;
  usageBreakdown?: TaskUsageBreakdown;
  pinned?: boolean;
}

export type SubagentModelTier = 'inherit' | 'fast' | 'reasoning';

/**
 * Per-task / per-subagent file modification scope policy
 */
export interface FileScopePolicy {
  /** 允許修改的相對路徑／glob 清單（未設定或空陣列表示無白名單限制） */
  writablePaths?: string[];
  /** 禁止修改的相對路徑／glob 清單（優先級高於 writablePaths） */
  readonlyPaths?: string[];
  /** 繼承自父任務／父代理人的上層範圍約束（子層僅能收窄，無法放寬） */
  parentPolicy?: FileScopePolicy;
}

/**
 * Result of post-execution / pre-merge out-of-scope file audit and revert
 */
export interface ScopeViolationAuditResult {
  checked: boolean;
  violatingFiles: string[];
  revertedFiles: string[];
  failedReverts: Array<{ path: string; reason: string }>;
}

/**
 * Subagent Definition metadata and capabilities
 */
export interface SubagentDefinition {
  name: string;
  description: string;
  role?: string;
  systemPrompt: string;
  allowedTools?: string[];
  enableWriteTools?: boolean;
  enableSubagentTools?: boolean;
  enableMcpTools?: boolean;
  model?: string;
  modelTier?: SubagentModelTier;
  maxTurns?: number;
  maxTokensBudget?: number;
  timeoutMs?: number;
  writablePaths?: string[];
  readonlyPaths?: string[];
}

/**
 * Subagent execution lifecycle states
 */
export type SubagentStatus =
  | 'pending'
  | 'running'
  | 'idle'
  | 'waiting_for_input'
  | 'completed'
  | 'error'
  | 'cancelled';

export interface SubagentStructuredReport {
  summary?: string;
  modifiedFiles?: string[];
  findings?: string[];
  verification?: string;
  openQuestions?: string[];
}

/**
 * Live Subagent instance state snapshot
 */
export interface SubagentInstanceInfo {
  id: string;
  parentId: string;
  sessionId: string;
  typeName: string;
  role: string;
  prompt: string;
  status: SubagentStatus;
  model?: string;
  depth: number;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  result?: string;
  error?: string;
  toolCallCount?: number;
  currentToolSummary?: string;
  tokenUsage?: TokenUsage;
  streamingText?: string;
  streamingThinking?: string;
  structuredReport?: SubagentStructuredReport;
  worktreePath?: string;
  worktreeBranch?: string;
  alias?: string;
  forkedFrom?: string;
}

export type SwarmWorkspaceMode = 'inherit' | 'worktree' | 'share' | 'branch';

export type SwarmMessageKind = 'message' | 'brief' | 'done' | 'stall' | 'quota' | 'user';

export interface SwarmScreenshot {
  path: string;
  caption: string;
}

export interface SwarmChannelInfo {
  name: string;
  topic?: string;
  createdBy: string;
  createdAt: number;
  archived?: boolean;
  members: string[];
}

export interface SwarmMemberInfo {
  name: string;
  subagentId: string;
  role: string;
  typeName: string;
  model?: string;
  status: SubagentStatus;
  addedBy: string;
  workspaceIsolation?: SwarmWorkspaceMode;
  channels?: string[];
  waitingSinceSeq?: number;
  waitMentionsOnly?: boolean;
  waitReason?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  forkedFrom?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SwarmMessage {
  id: string;
  seq: number;
  sessionId: string;
  channel: string;
  sender: string;
  senderSubagentId?: string;
  content: string;
  kind?: SwarmMessageKind;
  mentions: string[];
  screenshots?: SwarmScreenshot[];
  timestamp: number;
}

export interface SwarmPlanOverview {
  goal: { title: string; line: string };
  tasks: Record<string, string>;
  threads: Array<{ id: string; title: string; goal: string; tasks: string[] }>;
  updatedAt: number;
}

export interface SwarmBoardState {
  sessionId: string;
  title: string;
  headSeq: number;
  channels: SwarmChannelInfo[];
  members: SwarmMemberInfo[];
  messages: SwarmMessage[];
  plan?: SwarmPlanOverview;
  stallMonitorEnabled?: boolean;
  lastActivityAt?: number;
  updatedAt: number;
}

export interface SwarmPersistenceAdapter {
  saveSwarmBoard(state: SwarmBoardState): void;
  loadSwarmBoard(sessionId: string): SwarmBoardState | null;
  appendSwarmMessage(message: SwarmMessage): void;
  deleteSwarmBoard(sessionId: string): void;
}

export type ScheduleKind = 'timer' | 'cron';

export interface ScheduleInfo {
  id: string;
  sessionId: string;
  kind: ScheduleKind;
  prompt: string;
  createdAt: number;
  nextRunAt?: number;
  durationSeconds?: number;
  cronExpression?: string;
  timezone?: string;
  jitterMs?: number;
  missedTriggerPolicy?: import('./automation.js').AutomationMissedTriggerPolicy;
  overlapPolicy?: import('./automation.js').AutomationOverlapPolicy;
  maxParallelRuns?: number;
  expiresAt?: number;
  scheduledFor?: number;
  timerCondition?: string;
  maxIterations?: number;
  iterations: number;
  isDaemon: boolean;
}

export interface WakeupEventInfo {
  id?: string;
  sessionId: string;
  source: 'subagent' | 'schedule' | 'message';
  sourceId?: string;
  summary: string;
  timestamp: number;
}

export interface SessionChangedFile {
  path: string;
  diff?: FileDiff;
  updatedAt: number;
  source: 'main' | 'subagent';
  subagentId?: string;
  subagentRole?: string;
}


