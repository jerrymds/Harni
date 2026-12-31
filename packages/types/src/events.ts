import type {
  AgentMode,
  AgentStatus,
  AntigravityExecutionMode,
  LLMProviderType,
  QuestionPrompt,
  SubagentInstanceInfo,
  SubagentModelTier,
  SubagentStatus,
  SwarmPlanOverview,
  TaskState,
  ThinkingDepth,
} from './agent.js';
import type { CheckpointInfo, FileDiff, FileDiagnosticsResult, FileNode, WorkspaceInfo, WorktreeStatusInfo } from './files.js';
import type { AppLocale } from './i18n.js';
import type { MemoryItem, MemoryReflectionSummary } from './memory.js';
import type {
  AutomationDraft,
  AutomationNotificationDeliveryRecord,
  AutomationNotificationPayload,
  AutomationRunRecord,
  AutomationTriggerAuditRecord,
  AutomationWithHistory,
} from './automation.js';
import type { McpAppDescriptor } from './mcpApps.js';
import type { ToolCallRequest, ToolResult } from './tools.js';

/**
 * Server -> Client Event Payloads
 */
export interface ServerToClientEvents {
  'chat:token': { text: string; sessionId?: string; taskId?: string };
  'chat:thinking': { thought: string; sessionId?: string; taskId?: string };
  'task:state': TaskState & { sessionId?: string };
  'task:status': { status: AgentStatus; taskId: string; sessionId?: string };
  'question:ask': QuestionPrompt & { sessionId?: string; taskId?: string; subagentId?: string; subagentRole?: string };
  'tool:request': ToolCallRequest & { sessionId?: string; taskId?: string };
  'tool:result': ToolResult & { sessionId?: string; taskId?: string };
  'file:diff': FileDiff & { sessionId?: string; taskId?: string; subagentId?: string; subagentRole?: string };
  'file:content': { path: string; content: string; sessionId?: string };
  'file:diagnostics': FileDiagnosticsResult & { sessionId?: string; taskId?: string };
  'terminal:data': { data: string; sessionId?: string; terminalId?: string };
  'workspace:tree': { tree: FileNode[] };
  'workspace:dir': { path: string; children: FileNode[]; workspaceRoot?: string };
  'workspace:info': WorkspaceInfo;
  'subagent:spawned': { sessionId?: string; subagent: SubagentInstanceInfo };
  'subagent:status': { sessionId?: string; subagentId: string; status: SubagentStatus; error?: string };
  'subagent:token': { sessionId?: string; subagentId: string; text: string; isThinking?: boolean };
  'subagent:tool': { sessionId?: string; subagentId: string; toolName: string; summary?: string; status: 'start' | 'complete' | 'error' };
  'subagent:completed': {
    sessionId?: string;
    subagentId: string;
    status: SubagentStatus;
    result: string;
    error?: string;
    durationMs: number;
    tokenUsage?: import('./agent.js').TokenUsage;
    codeModified?: boolean;
    structuredReport?: import('./agent.js').SubagentStructuredReport;
    worktreePath?: string;
    worktreeBranch?: string;
    background?: boolean;
    role?: string;
  };
  'wakeup:queued': {
    sessionId: string;
    source: 'subagent' | 'schedule' | 'message';
    sourceId?: string;
    summary: string;
  };
  'schedule:created': {
    sessionId: string;
    scheduleId: string;
    kind: 'timer' | 'cron';
    prompt: string;
    nextRunAt?: number;
    cronExpression?: string;
    durationSeconds?: number;
    isDaemon?: boolean;
    iterations?: number;
  };
  'schedule:triggered': {
    sessionId: string;
    scheduleId: string;
    prompt: string;
    iteration: number;
  };
  'schedule:cancelled': {
    sessionId: string;
    scheduleId: string;
    reason?: string;
  };
  'swarm:updated': import('./agent.js').SwarmBoardState;
  'swarm:message': import('./agent.js').SwarmMessage;
  'swarm:quota': { sessionId: string; memberName?: string; subagentId?: string; model?: string; message: string; timestamp: number };
  'swarm:stall': { sessionId: string; idleMs: number; headSeq: number; message: string; timestamp: number };
  'test:result': {
    passed: boolean;
    command: string;
    output: string;
    exitCode: number;
    sessionId?: string;
    taskId?: string;
    retries?: number;
    durationMs?: number;
  };
  'checkpoint:created': { checkpoint: CheckpointInfo; sessionId?: string };
  'checkpoint:restored': { checkpointId: string; sessionId?: string; success: boolean; message: string };
  'checkpoint:pruned': { deletedCheckpoints: number; deletedBranches: number; sessionId?: string };
  'worktree:status': WorktreeStatusInfo;
  'probe:result': {
    sessionId?: string;
    taskId?: string;
    result: import('./probe.js').ContrastiveProbeResult;
  };
  'memory:learned': {
    sessionId?: string;
    taskId?: string;
    summary: MemoryReflectionSummary;
    memories: Array<Pick<MemoryItem, 'id' | 'title' | 'category' | 'scope' | 'source'>>;
  };
  'session:compacted': {
    sessionId: string;
    beforeCount: number;
    afterCount: number;
    beforeTokens: number;
    afterTokens: number;
    prunedCount: number;
  };
  'hook:executed': import('./hooks.js').HookExecutionRecord;
  'oauth:updated': {
    provider: 'google' | 'mcp' | 'openai';
    success: boolean;
    serverName?: string;
    email?: string;
    name?: string;
    picture?: string;
    plan?: string;
    authenticatedAt?: number;
    error?: string;
  };
  'mcp:apps:updated': {
    apps: McpAppDescriptor[];
  };
  'automation:updated': {
    automation: AutomationWithHistory;
  };
  'automation:deleted': {
    automationId: string;
  };
  'automation:run:started': {
    automationId: string;
    run: AutomationRunRecord;
  };
  'automation:run:completed': {
    automationId: string;
    run: AutomationRunRecord;
    automation: AutomationWithHistory;
  };
  'automation:draft': {
    sessionId?: string;
    draft: AutomationDraft;
  };
  'automation:notification': {
    notification: AutomationNotificationPayload;
    delivery?: AutomationNotificationDeliveryRecord;
    desktopEnabled: boolean;
  };
  'automation:trigger:event': AutomationTriggerAuditRecord;
  'error': { code: string; message: string; sessionId?: string; taskId?: string; details?: unknown };
}

/**
 * Client -> Server Event Payloads
 */
export interface ClientToServerEvents {
  'session:subscribe': { sessionId: string };
  'session:unsubscribe': { sessionId: string };
  'session:compact': {
    sessionId: string;
    history?: import('./agent.js').ChatMessage[];
  };
  'user:prompt': {
    sessionId?: string;
    prompt: string;
    attachments?: import('./agent.js').FileAttachment[];
    mode?: AgentMode;
    provider?: LLMProviderType;
    model?: string;
    apiKey?: string;
    baseURL?: string;
    autoApprove?: boolean;
    autoTest?: boolean;
    testCommand?: string;
    enableWorktree?: boolean;
    enableCheckpoint?: boolean;
    subagentsEnabled?: boolean;
    modelTierMap?: Partial<Record<SubagentModelTier, string>>;
    strictOrchestration?: boolean;
    antigravityMode?: AntigravityExecutionMode;
    thinkingDepth?: ThinkingDepth;
    contextFiles?: string[];
    workspaceRoot?: string;
    history?: import('./agent.js').ChatMessage[];
    maxTurns?: number;
    contextWindow?: number;
    locale?: AppLocale;
  };
  'locale:set': { locale: AppLocale };
  'task:new': { sessionId?: string } | Record<string, never>;
  'task:cancel': { taskId?: string; sessionId?: string };
  'subagent:kill': { subagentId: string; sessionId?: string };
  'checkpoint:rollback': { checkpointId?: string; sessionId?: string; workspaceRoot?: string };
  'checkpoint:prune': { workspaceRoot?: string; maxRetained?: number } | Record<string, never>;
  'worktree:merge': { sessionId?: string; commitMessage?: string; workspaceRoot?: string };
  'worktree:discard': { sessionId?: string; workspaceRoot?: string };
  'swarm:post': { sessionId: string; content: string; channel?: string };
  'swarm:model': { sessionId: string; name: string; model: string };
  'swarm:worktree': { sessionId: string; subagentId: string; action: 'merge' | 'discard'; commitMessage?: string };
  'swarm:plan': { sessionId: string; plan: SwarmPlanOverview };
  'tool:approve': {
    sessionId?: string;
    toolCallId: string;
    approved: boolean;
    feedback?: string;
  };
  'question:answer': {
    sessionId?: string;
    toolCallId: string;
    answers: string[];
    customInput?: string;
  };
  'terminal:input': { data: string; terminalId?: string; sessionId?: string };
  'terminal:resize': { cols: number; rows: number; terminalId?: string; sessionId?: string };
  'terminal:create': { terminalId?: string; workspaceRoot?: string; cols?: number; rows?: number; shell?: string } | Record<string, never>;
  'terminal:close': { terminalId: string };
  'file:open': { path: string; workspaceRoot?: string };
  'file:save': { path: string; content: string; workspaceRoot?: string };
  'workspace:set': { path: string };
  'workspace:refresh': { workspaceRoot?: string } | Record<string, never>;
  'workspace:getDir': { path: string; workspaceRoot?: string };
}

/**
 * Generic WebSocket Message Envelope
 */
export type ServerMessage = {
  [K in keyof ServerToClientEvents]: {
    type: K;
    payload: ServerToClientEvents[K];
    timestamp?: number;
  };
}[keyof ServerToClientEvents];

export type ClientMessage = {
  [K in keyof ClientToServerEvents]: {
    type: K;
    payload: ClientToServerEvents[K];
    timestamp?: number;
  };
}[keyof ClientToServerEvents];
