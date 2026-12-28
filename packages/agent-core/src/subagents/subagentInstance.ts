import { EventEmitter } from 'node:events';
import {
  stripTrailingChars,
  type AppLocale,
  type ChatMessage,
  type FileDiagnosticsResult,
  type FileDiff,
  type FileScopePolicy,
  type NormalizedOsSandboxConfig,
  type OsSandboxConfig,
  type ScopeViolationAuditResult,
  type SubagentDefinition,
  type SubagentInstanceInfo,
  type SubagentModelTier,
  type SubagentStatus,
  type SubagentStructuredReport,
  type SystemPromptSection,
  type TokenUsage,
  type ToolCall,
  type ToolCallMiddlewareContext,
  type ToolCallRequest,
  type ToolResult,
  type WorkflowPluginContext,
} from '@harni/types';
import { ContextManager } from '../context/contextManager.js';
import { SystemPromptBuilder } from '../prompts/systemPrompt.js';
import type {
  BaseLLMProvider,
  ProviderCompletionResult,
  StreamChunk,
} from '../providers/baseProvider.js';
import { HARNI_ACP_MCP_TOOL_PREFIX } from '../providers/harniAcpMcpBridge.js';
import { AutoTestRunner } from '../testing/autoTestRunner.js';
import type { ToolExecutionContext } from '../tools/baseTool.js';
import { normalizeToolArguments, normalizeToolCall } from '../tools/toolAdapter.js';
import { ToolRegistry } from '../tools/toolRegistry.js';
import type { McpServerManager } from '../mcp/mcpServerManager.js';
import { isRateLimitError } from '../utils/rateLimit.js';
import { assertLocalOnlyAllowed } from '../utils/localOnlyGuard.js';
import { formatOsSandboxPromptNote } from '../sandbox/osSandbox.js';
import {
  normalizeOsSandboxConfig,
} from '@harni/types';
import {
  auditAndRevertOutOfScopeChanges,
  captureBaselineChangedFiles,
  constrainFileScopePolicy,
  formatFileScopePromptSection,
  formatScopeViolationWarning,
  hasActiveFileScope,
  isFileScopeCheckedTool,
  isPathWritable,
  mergeFileScopePolicies,
} from '../utils/fileScopeGuard.js';
import { resolveCanonicalToolName } from '../tools/toolAdapter.js';
import type { GitCheckpointService } from '../git/gitCheckpointService.js';
import type { WorkflowPluginManager } from '../plugins/pluginManager.js';
import type { SwarmBoardService } from '../swarm/swarmBoardService.js';
import type { MemoryService } from '../memory/memoryService.js';
import type { SubagentManager } from './subagentManager.js';
import type { SubagentExecutionResult } from './subagentTypes.js';

export interface SubagentInstanceOptions {
  id: string;
  parentId: string;
  sessionId: string;
  depth: number;
  definition: SubagentDefinition;
  role: string;
  prompt: string;
  model?: string;
  locale?: AppLocale;
  modelTierMap?: Partial<Record<SubagentModelTier, string>>;
  workspaceRoot: string;
  mainWorkspaceRoot?: string;
  provider: BaseLLMProvider;
  toolRegistry: ToolRegistry;
  mcpManager?: McpServerManager;
  subagentManager?: SubagentManager;
  parentSignal?: AbortSignal;
  onFileDiff?: (diff: FileDiff) => void;
  onDiagnostics?: (data: FileDiagnosticsResult) => void;
  onTerminalData?: (data: string) => void;
  onCodeModified?: () => void;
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
  anthropicOAuth?: boolean;
  openaiOAuth?: boolean;
  openaiAccountId?: string;
  maxRateLimitRetries?: number;
  rateLimitBaseDelayMs?: number;
  maxTokensBudget?: number;
  timeoutMs?: number;
  writablePaths?: string[];
  readonlyPaths?: string[];
  parentFileScopePolicy?: FileScopePolicy;
  gitCheckpointService?: GitCheckpointService;
  worktreePath?: string;
  worktreeBranch?: string;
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
  pluginManager?: WorkflowPluginManager;
  alias?: string;
  forkedFrom?: string;
  initialMessages?: ChatMessage[];
  swarmBoardService?: SwarmBoardService;
  getSessionMessages?: () => ChatMessage[];
  getAvailableModelsWithQuota?: () => Promise<import('@harni/types').ModelQuotaResponse | null>;
  memoryService?: MemoryService;
  localOnlyMode?: boolean;
  osSandboxConfig?: Partial<OsSandboxConfig>;
  usingCustomProvider?: boolean;
}

export class SubagentInstance extends EventEmitter {
  public readonly id: string;
  public readonly parentId: string;
  public readonly sessionId: string;
  public readonly depth: number;
  public readonly definition: SubagentDefinition;
  public readonly role: string;
  public readonly prompt: string;
  public model?: string;
  public readonly alias?: string;
  public readonly forkedFrom?: string;
  public workspaceRoot: string;

  private worktreePath?: string;
  private worktreeBranch?: string;

  private provider: BaseLLMProvider;
  private toolRegistry: ToolRegistry;
  private contextManager: ContextManager;
  private mcpManager?: McpServerManager;
  private subagentManager?: SubagentManager;
  private parentSignal?: AbortSignal;
  private onFileDiff?: (diff: FileDiff) => void;
  private onDiagnostics?: (data: FileDiagnosticsResult) => void;
  private onTerminalData?: (data: string) => void;
  private onCodeModified?: () => void;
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
  private anthropicOAuth?: boolean;
  private openaiOAuth?: boolean;
  private openaiAccountId?: string;
  private maxRateLimitRetries: number;
  private rateLimitBaseDelayMs: number;
  private maxTokensBudget?: number;
  private timeoutMs?: number;
  private fileScopePolicy?: FileScopePolicy;
  private gitCheckpointService?: GitCheckpointService;
  private baselineChangedFiles?: Set<string>;
  private lastScopeAudit?: ScopeViolationAuditResult;
  private structuredReport?: SubagentStructuredReport;
  private completionPromise: Promise<SubagentExecutionResult> | null = null;

  private abortController: AbortController | null = null;
  private currentToolSummary?: string;
  private pluginManager?: WorkflowPluginManager;
  private locale?: AppLocale;
  private modelTierMap?: Partial<Record<SubagentModelTier, string>>;
  private pluginStates = new Map<string, unknown>();
  private codeModified = false;
  private modifiedFiles = new Set<string>();
  private reportedUsage: TokenUsage = {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
  };
  private hasReportedUsage = false;

  private status: SubagentStatus = 'pending';
  private result?: string;
  private error?: string;
  private toolCallCount = 0;
  private createdAt = Date.now();
  private updatedAt = Date.now();
  private completedAt?: number;
  private isLoopRunning = false;
  private initialPromptAppended = false;
  private pendingInbox: string[] = [];
  private swarmBoardService?: SwarmBoardService;
  private getSessionMessages?: () => ChatMessage[];
  private getAvailableModelsWithQuota?: () => Promise<import('@harni/types').ModelQuotaResponse | null>;
  private memoryService?: MemoryService;
  private mainWorkspaceRoot?: string;
  private localOnlyMode: boolean = false;
  private osSandboxConfig: NormalizedOsSandboxConfig;
  private usingCustomProvider: boolean = false;

  constructor(options: SubagentInstanceOptions) {
    super();
    this.id = options.id;
    this.parentId = options.parentId;
    this.sessionId = options.sessionId;
    this.depth = options.depth;
    this.definition = options.definition;
    this.role = options.role;
    this.prompt = options.prompt;
    this.model = options.model;
    this.locale = options.locale;
    this.modelTierMap = options.modelTierMap;
    this.alias = options.alias;
    this.forkedFrom = options.forkedFrom;
    this.workspaceRoot = options.workspaceRoot;
    this.mainWorkspaceRoot = options.mainWorkspaceRoot || options.workspaceRoot;
    this.swarmBoardService = options.swarmBoardService;
    this.getSessionMessages = options.getSessionMessages;
    this.getAvailableModelsWithQuota = options.getAvailableModelsWithQuota;
    this.memoryService = options.memoryService;
    this.localOnlyMode = Boolean(options.localOnlyMode);
    this.osSandboxConfig = normalizeOsSandboxConfig(options.osSandboxConfig);
    this.usingCustomProvider = Boolean(options.usingCustomProvider);
    this.provider = options.provider;
    this.toolRegistry = options.toolRegistry;
    this.mcpManager = options.mcpManager;
    this.subagentManager = options.subagentManager;
    this.parentSignal = options.parentSignal;
    this.onFileDiff = options.onFileDiff;
    this.onDiagnostics = options.onDiagnostics;
    this.onTerminalData = options.onTerminalData;
    this.onCodeModified = options.onCodeModified;
    this.executeTerminalCommand = options.executeTerminalCommand;
    this.requestToolApproval = options.requestToolApproval;
    this.anthropicOAuth = options.anthropicOAuth;
    this.openaiOAuth = options.openaiOAuth;
    this.openaiAccountId = options.openaiAccountId;
    this.maxRateLimitRetries = options.maxRateLimitRetries ?? 2;
    this.rateLimitBaseDelayMs = options.rateLimitBaseDelayMs ?? 1000;
    this.maxTokensBudget = options.maxTokensBudget ?? options.definition.maxTokensBudget;
    this.timeoutMs = options.timeoutMs ?? options.definition.timeoutMs;
    this.gitCheckpointService = options.gitCheckpointService;
    const ownScopePolicy = mergeFileScopePolicies(
      {
        writablePaths: options.writablePaths,
        readonlyPaths: options.readonlyPaths,
      },
      {
        writablePaths: options.definition.writablePaths,
        readonlyPaths: options.definition.readonlyPaths,
      },
    );
    this.fileScopePolicy = constrainFileScopePolicy(
      ownScopePolicy,
      options.parentFileScopePolicy,
    );
    this.worktreePath = options.worktreePath;
    this.worktreeBranch = options.worktreeBranch;
    this.askUserQuestion = options.askUserQuestion;
    this.pluginManager = options.pluginManager;
    this.contextManager = new ContextManager({
      maxContextTokens: 80000,
      slidingWindowTurnLimit: 20,
    });
    if (options.initialMessages && options.initialMessages.length > 0) {
      const cloned = options.initialMessages.map((msg) => ({
        ...msg,
        toolCalls: msg.toolCalls ? msg.toolCalls.map((tc) => ({ ...tc })) : undefined,
        attachments: msg.attachments ? msg.attachments.map((att) => ({ ...att })) : undefined,
      }));
      this.contextManager.setMessages(cloned);
    }
  }

  public getPluginManager(): WorkflowPluginManager | undefined {
    return this.pluginManager;
  }

  public setPluginManager(pluginManager?: WorkflowPluginManager): void {
    this.pluginManager = pluginManager;
  }

  public getFileScopePolicy(): FileScopePolicy | undefined {
    return this.fileScopePolicy;
  }

  public isReadOnly(): boolean {
    const allowedCanonical = this.definition.allowedTools?.map((t) =>
      resolveCanonicalToolName(t),
    );
    return (
      this.definition.enableWriteTools === false &&
      (!allowedCanonical ||
        (!allowedCanonical.includes('run_command') &&
          !allowedCanonical.includes('write_file') &&
          !allowedCanonical.includes('edit_file')))
    );
  }

  public getBaselineChangedFiles(): Set<string> | undefined {
    return this.baselineChangedFiles;
  }

  private createPluginContext(): WorkflowPluginContext {
    return {
      sessionId: this.sessionId,
      taskId: this.id,
      isSubagent: true,
      subagentId: this.id,
      subagentRole: this.role,
      depth: this.depth,
      signal: this.abortController?.signal,
      getWorkspaceRoot: () => this.workspaceRoot,
      setWorkspaceRoot: (
        newRoot: string,
        meta?: { isWorktree?: boolean; branch?: string },
      ) => {
        this.setWorkspaceRoot(newRoot);
        if (meta?.isWorktree) {
          this.worktreePath = newRoot;
        }
        if (meta?.branch) {
          this.worktreeBranch = meta.branch;
        }
      },
      getMainWorkspaceRoot: () => this.mainWorkspaceRoot || this.workspaceRoot,
      getPluginState: <T>(pluginId: string, initializer?: () => T): T => {
        let state = this.pluginStates.get(pluginId) as T;
        if (state === undefined && initializer) {
          state = initializer();
          this.pluginStates.set(pluginId, state);
        }
        return state;
      },
      setPluginState: <T>(pluginId: string, state: T): void => {
        this.pluginStates.set(pluginId, state);
      },
      addMessage: (message: ChatMessage) => {
        this.contextManager.addMessage(message);
      },
      getMessages: () => this.contextManager.getMessages(),
      setStatus: (status: import('@harni/types').AgentStatus) => {
        this.setStatus(status as SubagentStatus);
      },
      syncTaskState: () => {},
      emitEvent: () => {},
      invokeLLM: async (prompt: string, systemPrompt?: string) => {
        if (this.provider.providerType === 'antigravity') {
          throw new Error('Direct non-agent LLM completion is disabled for Antigravity provider');
        }
        const comp = await this.provider.streamCompletion(
          [
            {
              id: `sub_invoke_${Date.now()}`,
              role: 'user',
              content: prompt,
              timestamp: Date.now(),
            },
          ],
          systemPrompt || 'You are an autonomous AI subagent.',
          [],
          () => {},
          this.abortController?.signal,
        );
        return comp.text;
      },
      requestToolApproval: async (
        toolCall: import('@harni/types').ToolCall,
        approvalOptions?: { force?: boolean },
      ) => {
        if (!this.requestToolApproval) {
          return { approved: false, feedback: 'Approval not configured' };
        }
        return await this.requestToolApproval(
          this.sessionId,
          {
            id: toolCall.id,
            name: toolCall.name,
            arguments: (toolCall.arguments || {}) as Record<string, unknown>,
            requiresApproval: true,
            subagentId: this.id,
            subagentRole: this.role,
          },
          this.abortController?.signal,
          approvalOptions,
        );
      },
      notifyCodeModified: (filePath?: string) => {
        this.codeModified = true;
        if (filePath) {
          this.modifiedFiles.add(filePath);
        }
        this.onCodeModified?.();
      },
      notifyDiagnostics: (diag) => {
        this.onDiagnostics?.(diag);
      },
      notifyTerminalData: (data) => {
        this.onTerminalData?.(data);
      },
      isSubagentsEnabled: () => false,
      getAutoTestConfig: () => undefined,
      getFileScopePolicy: () => this.fileScopePolicy,
    };
  }

  private static readonly NO_MODIFICATION_REGEX =
    /^(?:無|无|none|n\/a|nil|沒有|没有|未修改|no\s+files?(?:\s+modified|\s+changed)?)(?:$|\.$|\.\s|[（(\s:：—–]|-\s|-$|修改|變更|变更|任何|檔案|文件)/i;

  public static extractCleanFilePath(raw: string, workspaceRoot?: string): string | null {
    if (!raw || typeof raw !== 'string') return null;

    const stripFormatting = (val: string): string => {
      let cur = val.trim();
      let prev: string;
      do {
        prev = cur;
        cur = cur.trim();
        while (cur.startsWith('**') || cur.startsWith('__') || cur.startsWith('`')) {
          cur = cur.startsWith('`') ? cur.slice(1) : cur.slice(2);
        }
        while (cur.endsWith('**') || cur.endsWith('__') || cur.endsWith('`')) {
          cur = cur.endsWith('`') ? cur.slice(0, -1) : cur.slice(0, -2);
        }
        cur = cur.trim();
        if (
          (cur.startsWith('"') && cur.endsWith('"') && cur.length >= 2) ||
          (cur.startsWith("'") && cur.endsWith("'") && cur.length >= 2) ||
          (cur.startsWith('*') && cur.endsWith('*') && cur.length >= 2 && !cur.startsWith('**'))
        ) {
          cur = cur.slice(1, -1).trim();
        }
      } while (cur !== prev);
      return cur;
    };

    const stripFileProtocol = (val: string): string =>
      val
        .replace(/^file:[\\/]+([a-zA-Z]:[\\/])/i, '$1')
        .replace(/^file:\/+(?=\/)/i, '')
        .replace(/^file:(?=\/)/i, '')
        .replace(/^file:[\\]+/i, '');

    let s = stripFormatting(raw);
    if (!s || SubagentInstance.NO_MODIFICATION_REGEX.test(s)) {
      return null;
    }

    const mdMatch =
      s.match(/\[([^\]]+)\]\(([^()\s]*(?:\([^()]*\)[^()\s]*)*)\)/) ??
      s.match(/\[([^\]]+)\]\(([^)]*)\)/);
    if (mdMatch) {
      const label = mdMatch[1].trim();
      const target = mdMatch[2].trim();
      const isNonFileScheme =
        /^[a-zA-Z][a-zA-Z0-9+.-]+:/i.test(target) && !/^file:/i.test(target);
      const isFileTarget = target.length > 0 && !target.startsWith('#') && !isNonFileScheme;
      s = isFileTarget ? target : label;
      try {
        s = decodeURIComponent(s);
      } catch {
        // Keep raw target if percent-encoding is malformed
      }
      s = stripFileProtocol(s);
      s = s.replace(/#.*$/, '');
    }

    s = s.replace(/[：].*$/, '');
    s = s.replace(/\s*:\s+.*$/, '');
    s = s.replace(/\s+[-–—]\s+.*$/, '');
    s = s.replace(/\s+[（(][^（）()]*[）)]$/, '').replace(/（[^（）]*）$/, '');
    s = stripFormatting(s);
    s = s.replace(/#.*$/, '');

    if (/^file:/i.test(s)) {
      try {
        s = decodeURIComponent(s);
      } catch {
        // Keep raw value if percent-encoding is malformed
      }
      s = stripFileProtocol(s);
    }

    s = stripFormatting(s);
    s = s.replace(/^(.{2,}?):\d+(?:[:-]\d+)*$/, '$1');
    s = stripFormatting(s);

    if (
      !s ||
      /[\r\n[\]]/.test(s) ||
      /^[a-zA-Z][a-zA-Z0-9+.-]{1,}:/i.test(s) ||
      SubagentInstance.NO_MODIFICATION_REGEX.test(s)
    ) {
      return null;
    }

    s = s.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
    if (workspaceRoot && workspaceRoot.trim()) {
      const normRoot = stripTrailingChars(workspaceRoot.trim().replace(/\\/g, '/'), '/');
      if (normRoot) {
        const isWindowsDrive = /^[a-zA-Z]:(?:\/|$)/.test(normRoot);
        const matchesExactRoot = isWindowsDrive
          ? s.toLowerCase() === normRoot.toLowerCase()
          : s === normRoot;
        if (matchesExactRoot) {
          return null;
        }
        const prefix = `${normRoot}/`;
        const matchesPrefix = isWindowsDrive
          ? s.toLowerCase().startsWith(prefix.toLowerCase())
          : s.startsWith(prefix);
        if (matchesPrefix) {
          s = s.slice(prefix.length).replace(/^\/+/, '');
        }
      }
    }

    s = s.replace(/^(?:\.\/)+/, '');
    return s || null;
  }

  public static parseStructuredReport(
    text?: string,
    workspaceRoot?: string,
  ): SubagentStructuredReport | undefined {
    if (!text || typeof text !== 'string') return undefined;

    const matches: Array<{ title: string; index: number; length: number }> = [];
    let lineStart = 0;
    while (lineStart < text.length) {
      const nlIdx = text.indexOf('\n', lineStart);
      const lineEnd = nlIdx === -1 ? text.length : nlIdx;
      const rawLine =
        lineEnd > lineStart && text[lineEnd - 1] === '\r'
          ? text.slice(lineStart, lineEnd - 1)
          : text.slice(lineStart, lineEnd);

      let hashCount = 0;
      while (hashCount < rawLine.length && hashCount < 4 && rawLine[hashCount] === '#') {
        hashCount += 1;
      }
      if (
        hashCount >= 1 &&
        hashCount < rawLine.length &&
        (rawLine[hashCount] === ' ' || rawLine[hashCount] === '\t')
      ) {
        const title = rawLine.slice(hashCount + 1).trim();
        if (title.length > 0) {
          matches.push({
            title,
            index: lineStart,
            length: rawLine.length,
          });
        }
      }

      if (nlIdx === -1) break;
      lineStart = nlIdx + 1;
    }

    if (matches.length === 0) {
      return undefined;
    }

    const sections: Record<string, string> = {};
    for (let i = 0; i < matches.length; i++) {
      const current = matches[i];
      const start = current.index + current.length;
      const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
      sections[current.title.toLowerCase()] = text.slice(start, end).trim();
    }

    const parseBullets = (content?: string): string[] | undefined => {
      if (!content) return undefined;
      const items: string[] = [];
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (trimmed.startsWith('- ') || trimmed.startsWith('* ') || /^\d+\.\s+/.test(trimmed)) {
          const cleaned = trimmed
            .replace(/^[-*]\s+|\d+\.\s+/, '')
            .replace(/`/g, '')
            .trim();
          if (cleaned) {
            items.push(cleaned);
          }
        }
      }
      return items.length > 0 ? items : undefined;
    };

    const findSectionContent = (
      keywords: string[],
      exactKeywords?: string[],
    ): string | undefined => {
      for (const [title, content] of Object.entries(sections)) {
        if (
          keywords.some((kw) => title.includes(kw)) ||
          exactKeywords?.some((kw) => title === kw)
        ) {
          return content;
        }
      }
      return undefined;
    };

    const summaryContent = findSectionContent(['summary', '摘要', 'overview']);
    const modifiedContent = findSectionContent(
      [
        'modified files',
        'modified file',
        'files modified',
        'changed files',
        'changed file',
        '修改檔案',
        '修改的檔案',
        '變更檔案',
        '變更的檔案',
        '修改文件',
        '变更档案',
        '变更的档案',
        '变更文件',
      ],
      ['modified', '修改'],
    );
    const findingsContent = findSectionContent([
      'finding',
      '發現',
      'key finding',
      '關鍵發現',
      '重要發現',
    ]);
    const verificationContent = findSectionContent([
      'verification',
      '驗證',
      'testing',
      '測試結果',
      'verify',
    ]);
    const questionsContent = findSectionContent([
      'open question',
      'question',
      '待決問題',
      '未解決問題',
      'unresolved',
    ]);

    const rawModifiedFiles = parseBullets(modifiedContent);
    const cleanedModifiedFiles = rawModifiedFiles
      ? Array.from(
          new Set(
            rawModifiedFiles
              .map((item) => SubagentInstance.extractCleanFilePath(item, workspaceRoot))
              .filter((p): p is string => p !== null),
          ),
        )
      : undefined;
    const modifiedFiles =
      cleanedModifiedFiles && cleanedModifiedFiles.length > 0 ? cleanedModifiedFiles : undefined;
    const findings = parseBullets(findingsContent);
    const openQuestions = parseBullets(questionsContent);
    const summary = summaryContent?.trim() || undefined;
    const verification = verificationContent?.trim() || undefined;

    if (!summary && !modifiedFiles && !findings && !verification && !openQuestions) {
      return undefined;
    }

    return {
      summary,
      modifiedFiles,
      findings,
      verification,
      openQuestions,
    };
  }

  private buildFinalStructuredReport(text?: string): SubagentStructuredReport | undefined {
    const parsed = SubagentInstance.parseStructuredReport(text, this.workspaceRoot);
    if (this.modifiedFiles.size === 0) {
      return parsed;
    }
    const mergedFiles = Array.from(
      new Set(
        [...(parsed?.modifiedFiles ?? []), ...this.modifiedFiles]
          .map((p) => SubagentInstance.extractCleanFilePath(p, this.workspaceRoot))
          .filter((p): p is string => p !== null),
      ),
    );
    if (!parsed && mergedFiles.length === 0) {
      return undefined;
    }
    return {
      ...parsed,
      modifiedFiles: mergedFiles.length > 0 ? mergedFiles : undefined,
    };
  }

  private async streamCompletionWithRetry(
    messages: ChatMessage[],
    systemPrompt: string,
    tools: import('@harni/types').ToolDefinition[],
    onChunk: (chunk: StreamChunk) => void,
    onBeforeRetry?: () => void,
  ): Promise<ProviderCompletionResult> {
    let retryAttempt = 0;
    while (true) {
      try {
        return await this.provider.streamCompletion(
          messages,
          systemPrompt,
          tools,
          onChunk,
          this.abortController?.signal,
        );
      } catch (err: unknown) {
        if (this.abortController?.signal.aborted) {
          throw err;
        }
        const errMsg = err instanceof Error ? err.message : String(err);
        if (isRateLimitError(errMsg) && retryAttempt < this.maxRateLimitRetries) {
          const delayMs = this.rateLimitBaseDelayMs * Math.pow(2, retryAttempt);
          retryAttempt++;
          this.currentToolSummary = `Rate limited, retrying in ${Math.round(delayMs / 1000)}s (attempt ${retryAttempt}/${this.maxRateLimitRetries})...`;
          onBeforeRetry?.();
          await new Promise<void>((resolve, reject) => {
            if (this.abortController?.signal.aborted) {
              reject(new Error('Subagent execution cancelled'));
              return;
            }
            const timer = setTimeout(() => {
              this.abortController?.signal.removeEventListener('abort', onAbort);
              resolve();
            }, delayMs);
            const onAbort = () => {
              clearTimeout(timer);
              this.abortController?.signal.removeEventListener('abort', onAbort);
              reject(new Error('Subagent execution cancelled'));
            };
            this.abortController?.signal.addEventListener('abort', onAbort, { once: true });
          });
          continue;
        }
        throw err;
      } finally {
        this.currentToolSummary = undefined;
      }
    }
  }

  private getUsage(): TokenUsage {
    return this.hasReportedUsage
      ? { ...this.reportedUsage }
      : this.contextManager.getTokenUsage();
  }

  public getInfo(): SubagentInstanceInfo {
    return {
      id: this.id,
      parentId: this.parentId,
      sessionId: this.sessionId,
      typeName: this.definition.name,
      role: this.role,
      prompt: this.prompt,
      status: this.status,
      model: this.model,
      depth: this.depth,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      completedAt: this.completedAt,
      result: this.result,
      error: this.error,
      toolCallCount: this.toolCallCount,
      currentToolSummary: this.currentToolSummary,
      tokenUsage: this.getUsage(),
      structuredReport: this.structuredReport,
      worktreePath: this.worktreePath,
      worktreeBranch: this.worktreeBranch,
      alias: this.alias,
      forkedFrom: this.forkedFrom,
    };
  }

  public setWorktreeInfo(worktreePath: string, worktreeBranch: string): void {
    this.worktreePath = worktreePath;
    this.worktreeBranch = worktreeBranch;
    this.updatedAt = Date.now();
  }

  public setWorkspaceRoot(workspaceRoot: string): void {
    this.workspaceRoot = workspaceRoot;
    this.provider.setWorkspaceRoot(workspaceRoot);
    this.updatedAt = Date.now();
  }

  public setModel(newModel: string): void {
    this.model = newModel;
    this.updatedAt = Date.now();
    this.provider.setModel(newModel);
    const getSettableAcpSession = (
      obj: unknown,
    ): { setModel: (m: string) => Promise<void> | void } | undefined => {
      if (!obj || typeof obj !== 'object' || !('acpSession' in obj)) {
        return undefined;
      }
      const candidate = (obj as { acpSession?: unknown }).acpSession;
      if (
        candidate &&
        typeof candidate === 'object' &&
        'setModel' in candidate &&
        typeof (candidate as { setModel?: unknown }).setModel === 'function'
      ) {
        return candidate as { setModel: (m: string) => Promise<void> | void };
      }
      return undefined;
    };
    const acpSession = getSettableAcpSession(this) ?? getSettableAcpSession(this.provider);
    if (acpSession) {
      Promise.resolve(acpSession.setModel(newModel)).catch(() => {});
    }
  }

  public async executeExternalToolCall(
    name: string,
    args: Record<string, unknown>,
    meta: { toolCallId: string; signal?: AbortSignal },
  ): Promise<ToolResult> {
    if (this.abortController?.signal.aborted || meta.signal?.aborted) {
      return {
        toolCallId: meta.toolCallId,
        isError: true,
        output: 'Subagent execution cancelled',
        summary: 'Cancelled',
      };
    }

    const normalized = normalizeToolCall(name, args);
    const toolCall: ToolCall = {
      id: meta.toolCallId,
      name: normalized.name,
      arguments: normalized.arguments,
    };

    this.toolCallCount++;
    this.currentToolSummary = `Subagent calling ${toolCall.name}`;
    this.emit('tool', {
      toolName: toolCall.name,
      summary: `Subagent called ${toolCall.name}`,
      status: 'start',
    });

    const mergedController = new AbortController();
    const instSignal = this.abortController?.signal;
    const onInstAbort = () => mergedController.abort();
    const onMetaAbort = () => mergedController.abort();
    instSignal?.addEventListener('abort', onInstAbort, { once: true });
    meta.signal?.addEventListener('abort', onMetaAbort, { once: true });

    try {
      const subCtx = this.pluginManager ? this.createPluginContext() : undefined;
      return await this.executeSingleToolCall(toolCall, subCtx, {
        recordToolMessage: false,
        signal: mergedController.signal,
      });
    } finally {
      instSignal?.removeEventListener('abort', onInstAbort);
      meta.signal?.removeEventListener('abort', onMetaAbort);
      this.currentToolSummary = undefined;
    }
  }

  public getStatus(): SubagentStatus {
    return this.status;
  }

  public getMessages(): ChatMessage[] {
    return this.contextManager.getMessages();
  }

  public getToolRegistry(): ToolRegistry {
    return this.toolRegistry;
  }

  public abort(reason?: string): void {
    if (this.status === 'completed' || this.status === 'cancelled' || this.status === 'error') {
      return;
    }
    this.currentToolSummary = undefined;
    this.status = 'cancelled';
    this.error = reason || 'Subagent execution cancelled';
    this.updatedAt = Date.now();
    this.completedAt = Date.now();
    this.abortController?.abort();
    this.emit('status', { status: this.status, error: this.error });
  }

  public async run(): Promise<SubagentExecutionResult> {
    if (this.completionPromise) {
      return this.completionPromise;
    }
    if (!this.initialPromptAppended) {
      this.initialPromptAppended = true;
      const initialUserMessage: ChatMessage = {
        id: `sub_msg_${Date.now()}`,
        role: 'user',
        content: this.prompt,
        timestamp: Date.now(),
      };
      this.contextManager.addMessage(initialUserMessage);
    }
    this.completionPromise = this.runLoop().finally(() => {
      this.completionPromise = null;
    });
    return this.completionPromise;
  }

  public async waitForCompletion(): Promise<SubagentExecutionResult> {
    if (this.completionPromise) {
      return await this.completionPromise;
    }
    return {
      id: this.id,
      typeName: this.definition.name,
      role: this.role,
      status: this.status,
      result: this.result || this.error || 'Subagent execution finished.',
      error: this.error,
      durationMs: this.completedAt ? this.completedAt - this.createdAt : Date.now() - this.createdAt,
      toolCallCount: this.toolCallCount,
      tokenUsage: this.getUsage(),
      codeModified: this.codeModified,
      structuredReport: this.structuredReport,
      worktreePath: this.worktreePath,
      worktreeBranch: this.worktreeBranch,
      alias: this.alias,
      forkedFrom: this.forkedFrom,
      ...(this.lastScopeAudit ? { scopeAudit: this.lastScopeAudit } : {}),
    };
  }

  public hasPendingInbox(): boolean {
    return this.pendingInbox.length > 0;
  }

  public isRunning(): boolean {
    return this.isLoopRunning;
  }

  public clearWorktreeInfo(): void {
    this.worktreePath = undefined;
    this.worktreeBranch = undefined;
  }

  public isTokenBudgetExhausted(): boolean {
    return Boolean(
      this.maxTokensBudget &&
        this.maxTokensBudget > 0 &&
        this.getUsage().totalTokens >= this.maxTokensBudget,
    );
  }

  public enqueueMessage(content: string, autoRunIfIdle = false): boolean {
    if (this.status === 'cancelled') {
      return false;
    }
    this.pendingInbox.push(content);
    if (
      autoRunIfIdle &&
      !this.isLoopRunning &&
      (this.status === 'completed' || this.status === 'idle')
    ) {
      this.completionPromise = this.runLoop().finally(() => {
        this.completionPromise = null;
      });
    }
    return true;
  }

  private drainInbox(): boolean {
    if (this.pendingInbox.length === 0) {
      return false;
    }
    const items = this.pendingInbox.splice(0, this.pendingInbox.length);
    for (const item of items) {
      this.contextManager.addMessage({
        id: `sub_inbox_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'user',
        content: item,
        timestamp: Date.now(),
      });
    }
    return true;
  }

  public async receiveMessage(content: string): Promise<string> {
    if (this.status === 'cancelled') {
      throw new Error(`Cannot send message to cancelled subagent (${this.id})`);
    }

    const userMessage: ChatMessage = {
      id: `sub_msg_${Date.now()}`,
      role: 'user',
      content,
      timestamp: Date.now(),
    };
    this.contextManager.addMessage(userMessage);

    if (!this.isLoopRunning) {
      const res = await this.runLoop();
      return res.result;
    }

    return 'Message delivered to running subagent.';
  }

  private async runLoop(): Promise<SubagentExecutionResult> {
    const startTime = Date.now();
    if (this.status === 'cancelled') {
      return {
        id: this.id,
        typeName: this.definition.name,
        role: this.role,
        status: 'cancelled',
        result: this.result || this.error || 'Subagent execution cancelled',
        error: this.error,
        durationMs: 0,
        toolCallCount: 0,
        tokenUsage: this.getUsage(),
        codeModified: false,
        structuredReport: this.structuredReport,
      };
    }

    if (this.parentSignal?.aborted) {
      this.abort('Parent task cancelled');
      return {
        id: this.id,
        typeName: this.definition.name,
        role: this.role,
        status: 'cancelled',
        result: 'Parent task cancelled',
        error: 'Parent task cancelled',
        durationMs: 0,
        toolCallCount: 0,
        tokenUsage: this.getUsage(),
        codeModified: false,
        structuredReport: this.structuredReport,
      };
    }

    if (this.localOnlyMode && !this.usingCustomProvider) {
      assertLocalOnlyAllowed({
        localOnlyMode: true,
        provider: this.provider.providerType,
        baseURL: this.provider.getBaseURL(),
        purpose: 'subagent',
      });
    }

    this.abortController = new AbortController();
    this.error = undefined;
    this.setStatus('running');

    if (
      this.baselineChangedFiles === undefined &&
      hasActiveFileScope(this.fileScopePolicy) &&
      this.gitCheckpointService
    ) {
      try {
        this.baselineChangedFiles = await captureBaselineChangedFiles(
          this.workspaceRoot,
          this.gitCheckpointService,
        );
      } catch {
        this.baselineChangedFiles = new Set<string>();
      }
    }

    let timeoutTimer: NodeJS.Timeout | null = null;
    let timedOut = false;
    const effectiveTimeoutMs = this.timeoutMs;
    if (effectiveTimeoutMs && effectiveTimeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        this.error = `Subagent execution timed out after ${effectiveTimeoutMs}ms`;
        this.abortController?.abort();
      }, effectiveTimeoutMs);
    }

    const onParentAbort = () => {
      this.abort('Parent task cancelled');
    };
    this.parentSignal?.addEventListener('abort', onParentAbort, { once: true });

    const maxTurns = this.definition.maxTurns ?? 15;
    let turn = 0;
    this.isLoopRunning = true;

    try {
      while (turn < maxTurns && !this.abortController?.signal.aborted) {
        this.drainInbox();
        turn++;

        let toolDefs = this.toolRegistry.getDefinitions();
        if (this.definition.enableMcpTools && this.mcpManager) {
          let mcpDefs = this.mcpManager.getToolDefinitions();
          if (this.definition.enableWriteTools === false) {
            mcpDefs = mcpDefs.filter((d) => this.mcpManager!.isToolAllowedForReadOnly(d.name));
          }
          toolDefs = [...toolDefs, ...mcpDefs];
        }

        const subCtx = this.pluginManager ? this.createPluginContext() : undefined;
        if (this.pluginManager && subCtx) {
          toolDefs = await this.pluginManager.runResolveTools(subCtx, toolDefs);
        }

        const baseSystemPrompt = this.definition.systemPrompt;
        const pluginSections =
          this.pluginManager && subCtx
            ? await this.pluginManager.runBuildSystemPrompt(subCtx)
            : undefined;

        const effectivePluginSections: SystemPromptSection[] = pluginSections
          ? [...pluginSections]
          : [];
        if (
          hasActiveFileScope(this.fileScopePolicy) &&
          !effectivePluginSections.some((s) => s.id === 'harni.file-scope')
        ) {
          effectivePluginSections.push({
            id: 'harni.file-scope',
            title: 'File Scope Restrictions',
            content: formatFileScopePromptSection(this.fileScopePolicy!),
            order: 35,
          });
        }

        const systemPrompt = SystemPromptBuilder.build({
          workspaceRoot: this.workspaceRoot,
          osSandboxNote: formatOsSandboxPromptNote(this.osSandboxConfig),
          mode: 'custom',
          locale: this.locale,
          customInstructions: `${baseSystemPrompt}\n\n[Role]: ${this.role}\n[Subagent Depth]: ${this.depth}`,
          tools: toolDefs,
          isSubagent: true,
          pluginSections:
            effectivePluginSections.length > 0 ? effectivePluginSections : undefined,
        });

        let turnHasUsageChunk = false;
        const seenAcpToolCallIds = new Set<string>();
        const startedAcpToolCallIds = new Set<string>();
        const endedAcpToolCallIds = new Set<string>();
        const result = await this.streamCompletionWithRetry(
          this.contextManager.getMessages(),
          systemPrompt,
          toolDefs,
          (chunk) => {
            if (this.abortController?.signal.aborted) return;
            if (chunk.type === 'token') {
              this.emit('token', { text: chunk.content, isThinking: false });
            } else if (chunk.type === 'thinking') {
              this.emit('token', { text: chunk.thought, isThinking: true });
            } else if (chunk.type === 'acp_tool') {
              if (chunk.name.startsWith(HARNI_ACP_MCP_TOOL_PREFIX)) {
                return;
              }
              const statusLower = chunk.status.toLowerCase();
              const isStart =
                statusLower === 'in_progress' ||
                statusLower === 'pending' ||
                statusLower === 'running';
              const isEnd =
                statusLower === 'completed' ||
                statusLower === 'failed' ||
                statusLower === 'error' ||
                statusLower === 'cancelled' ||
                statusLower === 'canceled';

              const toolCallKey = chunk.toolCallId || chunk.title || chunk.name;
              if (chunk.toolCallId && !seenAcpToolCallIds.has(chunk.toolCallId)) {
                seenAcpToolCallIds.add(chunk.toolCallId);
                this.toolCallCount++;
              }

              if (isStart) {
                this.currentToolSummary = `Subagent calling ${chunk.title || chunk.name}`;
                if (!startedAcpToolCallIds.has(toolCallKey)) {
                  startedAcpToolCallIds.add(toolCallKey);
                  this.emit('tool', {
                    toolName: chunk.name,
                    summary: `Subagent called ${chunk.title || chunk.name}`,
                    status: 'start',
                  });
                }
              } else if (isEnd) {
                this.currentToolSummary = undefined;
                if (!endedAcpToolCallIds.has(toolCallKey)) {
                  endedAcpToolCallIds.add(toolCallKey);
                  const isErr =
                    statusLower === 'failed' ||
                    statusLower === 'error' ||
                    statusLower === 'cancelled' ||
                    statusLower === 'canceled';
                  this.emit('tool', {
                    toolName: chunk.name,
                    summary: chunk.output
                      ? chunk.output.slice(0, 200)
                      : `${isErr ? 'Failed' : 'Finished'} ${chunk.title || chunk.name}`,
                    status: isErr ? 'error' : 'complete',
                  });
                }
              }
            } else if (chunk.type === 'tool_call') {
              this.currentToolSummary = `Subagent calling ${chunk.name}`;
              this.emit('tool', {
                toolName: chunk.name,
                summary: `Subagent called ${chunk.name}`,
                status: 'start',
              });
            } else if (chunk.type === 'usage' && chunk.usage) {
              turnHasUsageChunk = true;
              this.hasReportedUsage = true;
              this.reportedUsage.promptTokens += chunk.usage.promptTokens || 0;
              this.reportedUsage.completionTokens += chunk.usage.completionTokens || 0;
              this.reportedUsage.totalTokens =
                this.reportedUsage.promptTokens + this.reportedUsage.completionTokens;
              if (chunk.usage.cacheReadTokens) {
                this.reportedUsage.cacheReadTokens =
                  (this.reportedUsage.cacheReadTokens || 0) + chunk.usage.cacheReadTokens;
              }
              if (chunk.usage.cacheWriteTokens) {
                this.reportedUsage.cacheWriteTokens =
                  (this.reportedUsage.cacheWriteTokens || 0) + chunk.usage.cacheWriteTokens;
              }
            }
          },
          () => {
            this.emit('tool', {
              toolName: 'RateLimitRetry',
              summary: this.currentToolSummary || 'Rate limited, retrying...',
              status: 'running',
            });
          },
        );

        if (!turnHasUsageChunk && result.usage) {
          this.hasReportedUsage = true;
          this.reportedUsage.promptTokens += result.usage.promptTokens || 0;
          this.reportedUsage.completionTokens += result.usage.completionTokens || 0;
          this.reportedUsage.totalTokens =
            this.reportedUsage.promptTokens + this.reportedUsage.completionTokens;
          if (result.usage.cacheReadTokens) {
            this.reportedUsage.cacheReadTokens =
              (this.reportedUsage.cacheReadTokens || 0) + result.usage.cacheReadTokens;
          }
          if (result.usage.cacheWriteTokens) {
            this.reportedUsage.cacheWriteTokens =
              (this.reportedUsage.cacheWriteTokens || 0) + result.usage.cacheWriteTokens;
          }
        }

        if (
          this.maxTokensBudget &&
          this.maxTokensBudget > 0 &&
          this.getUsage().totalTokens >= this.maxTokensBudget
        ) {
          break;
        }

        const assistantMessage: ChatMessage = {
          id: `sub_asst_${Date.now()}`,
          role: 'assistant',
          content: result.text,
          thinking: result.thinking,
          toolCalls: result.toolCalls,
          timestamp: Date.now(),
        };
        this.contextManager.addMessage(assistantMessage);

        if (!result.toolCalls || result.toolCalls.length === 0) {
          if (this.drainInbox()) {
            continue;
          }
          // Finished execution
          this.currentToolSummary = undefined;
          this.result = result.text || 'Task completed successfully.';
          this.structuredReport = this.buildFinalStructuredReport(this.result);
          this.setStatus('completed');
          break;
        }

        // Execute tool calls
        for (const toolCall of result.toolCalls) {
          if (this.abortController?.signal.aborted) break;
          this.toolCallCount++;
          await this.executeSingleToolCall(toolCall, subCtx, { recordToolMessage: true });
        }
      }

      // A8 & P2-3: Reached maxTurns or maxTokensBudget summary call
      const hitTokenBudget =
        this.maxTokensBudget &&
        this.maxTokensBudget > 0 &&
        this.getUsage().totalTokens >= this.maxTokensBudget;
      const hitTurnLimit = turn >= maxTurns;

      if (
        (hitTurnLimit || hitTokenBudget) &&
        !this.abortController?.signal.aborted &&
        this.status === 'running'
      ) {
        const fallback = hitTokenBudget
          ? `Subagent reached token budget limit (${this.maxTokensBudget}) without a final report.`
          : `Subagent reached maximum turn limit (${maxTurns}) without a final report.`;
        try {
          const limitMsg: ChatMessage = {
            id: `sub_limit_${Date.now()}`,
            role: 'user',
            content: hitTokenBudget
              ? 'You have reached your token budget limit. Do not call any more tools. Provide your concise final report now: summarize what was completed, what remains, and key findings.'
              : 'You have reached the maximum turn limit. Do not call any more tools. Provide your final report now: summarize what was completed, what remains, and key findings.',
            timestamp: Date.now(),
          };
          this.contextManager.addMessage(limitMsg);

          const baseSystemPrompt = this.definition.systemPrompt;
          const systemPrompt = SystemPromptBuilder.build({
            workspaceRoot: this.workspaceRoot,
            osSandboxNote: formatOsSandboxPromptNote(this.osSandboxConfig),
            mode: 'custom',
            locale: this.locale,
            customInstructions: `${baseSystemPrompt}\n\n[Role]: ${this.role}\n[Subagent Depth]: ${this.depth}`,
            tools: [],
            isSubagent: true,
          });

          let summaryTurnUsageChunk = false;
          const summaryResult = await this.streamCompletionWithRetry(
            this.contextManager.getMessages(),
            systemPrompt,
            [],
            (chunk) => {
              if (this.abortController?.signal.aborted) return;
              if (chunk.type === 'token') {
                this.emit('token', { text: chunk.content, isThinking: false });
              } else if (chunk.type === 'thinking') {
                this.emit('token', { text: chunk.thought, isThinking: true });
              } else if (chunk.type === 'usage' && chunk.usage) {
                summaryTurnUsageChunk = true;
                this.hasReportedUsage = true;
                this.reportedUsage.promptTokens += chunk.usage.promptTokens || 0;
                this.reportedUsage.completionTokens += chunk.usage.completionTokens || 0;
                this.reportedUsage.totalTokens =
                  this.reportedUsage.promptTokens + this.reportedUsage.completionTokens;
                if (chunk.usage.cacheReadTokens) {
                  this.reportedUsage.cacheReadTokens =
                    (this.reportedUsage.cacheReadTokens || 0) + chunk.usage.cacheReadTokens;
                }
                if (chunk.usage.cacheWriteTokens) {
                  this.reportedUsage.cacheWriteTokens =
                    (this.reportedUsage.cacheWriteTokens || 0) + chunk.usage.cacheWriteTokens;
                }
              }
            },
            () => {
              this.emit('tool', {
                toolName: 'RateLimitRetry',
                summary: this.currentToolSummary || 'Rate limited, retrying...',
                status: 'running',
              });
            },
          );

          if (!summaryTurnUsageChunk && summaryResult.usage) {
            this.hasReportedUsage = true;
            this.reportedUsage.promptTokens += summaryResult.usage.promptTokens || 0;
            this.reportedUsage.completionTokens += summaryResult.usage.completionTokens || 0;
            this.reportedUsage.totalTokens =
              this.reportedUsage.promptTokens + this.reportedUsage.completionTokens;
            if (summaryResult.usage.cacheReadTokens) {
              this.reportedUsage.cacheReadTokens =
                (this.reportedUsage.cacheReadTokens || 0) + summaryResult.usage.cacheReadTokens;
            }
            if (summaryResult.usage.cacheWriteTokens) {
              this.reportedUsage.cacheWriteTokens =
                (this.reportedUsage.cacheWriteTokens || 0) + summaryResult.usage.cacheWriteTokens;
            }
          }

          if (this.status === 'running') {
            this.result = summaryResult.text?.trim() || fallback;
            this.structuredReport = this.buildFinalStructuredReport(this.result);
            this.setStatus('completed');
          }
        } catch {
          if (this.status === 'running') {
            this.result = fallback;
            this.structuredReport = this.buildFinalStructuredReport(this.result);
            this.setStatus('completed');
          }
        }
      }
    } catch (err: unknown) {
      if (timedOut) {
        this.error = `Subagent execution timed out after ${effectiveTimeoutMs}ms`;
        this.setStatus('error');
      } else if (this.abortController?.signal.aborted) {
        this.setStatus('cancelled');
      } else {
        const errorMsg = err instanceof Error ? err.message : String(err);
        this.error = errorMsg;
        this.setStatus('error');
        if (isRateLimitError(errorMsg)) {
          this.emit('quota', { model: this.model, message: errorMsg });
        }
      }
    } finally {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      this.currentToolSummary = undefined;
      this.isLoopRunning = false;
      this.abortController = null;
      this.completedAt = Date.now();
      if (onParentAbort) {
        this.parentSignal?.removeEventListener('abort', onParentAbort);
      }
    }

    let scopeAudit: ScopeViolationAuditResult | undefined;
    if (hasActiveFileScope(this.fileScopePolicy) && this.gitCheckpointService) {
      try {
        scopeAudit = await auditAndRevertOutOfScopeChanges({
          workspaceRoot: this.workspaceRoot,
          policy: this.fileScopePolicy,
          gitCheckpointService: this.gitCheckpointService,
          baselineChangedFiles: this.baselineChangedFiles,
        });
        this.lastScopeAudit = scopeAudit;
        if (scopeAudit.revertedFiles.length > 0) {
          const revertedSet = new Set(
            scopeAudit.revertedFiles.map((f) => f.replace(/\\/g, '/')),
          );
          for (const f of Array.from(this.modifiedFiles)) {
            const clean = SubagentInstance.extractCleanFilePath(f, this.workspaceRoot);
            if (clean && revertedSet.has(clean)) {
              this.modifiedFiles.delete(f);
            }
          }
          if (this.structuredReport?.modifiedFiles) {
            this.structuredReport.modifiedFiles =
              this.structuredReport.modifiedFiles.filter(
                (f) => !revertedSet.has(f.replace(/\\/g, '/')),
              );
          }
        }
        const warning = formatScopeViolationWarning(scopeAudit);
        if (warning) {
          if (this.result) {
            this.result = `${this.result}\n\n${warning}`;
          } else if (this.error) {
            this.error = `${this.error}\n\n${warning}`;
          } else {
            this.result = warning;
          }
        }
      } catch {
        // Non-fatal if git workspace audit fails
      }
    }

    const durationMs = Date.now() - startTime;
    return {
      id: this.id,
      typeName: this.definition.name,
      role: this.role,
      status: this.status,
      result: this.result || this.error || 'Subagent execution finished.',
      error: this.error,
      durationMs,
      toolCallCount: this.toolCallCount,
      tokenUsage: this.getUsage(),
      codeModified: this.codeModified,
      structuredReport: this.structuredReport,
      worktreePath: this.worktreePath,
      worktreeBranch: this.worktreeBranch,
      alias: this.alias,
      forkedFrom: this.forkedFrom,
      ...(scopeAudit ? { scopeAudit } : {}),
    };
  }

  private async executeSingleToolCall(
    toolCall: ToolCall,
    subCtx?: WorkflowPluginContext,
    options?: { recordToolMessage?: boolean; signal?: AbortSignal },
  ): Promise<ToolResult> {
    const effectiveSignal = options?.signal ?? this.abortController?.signal;
    const execContext: ToolExecutionContext = {
      workspaceRoot: this.workspaceRoot,
      mainWorkspaceRoot: this.mainWorkspaceRoot || this.workspaceRoot,
      executeTerminalCommand: this.executeTerminalCommand,
      sessionId: this.sessionId,
      taskId: this.id,
      depth: this.depth,
      subagentManager: this.subagentManager,
      swarmBoardService: this.swarmBoardService,
      memoryService: this.memoryService,
      agentAlias: this.alias || this.id,
      getSessionMessages: this.getSessionMessages,
      getAvailableModelsWithQuota: this.getAvailableModelsWithQuota,
      resolveForkMessages: (source: string) =>
        this.subagentManager?.resolveForkMessages(
          this.sessionId,
          source,
          this.getSessionMessages,
        ),
      provider: this.provider.providerType,
      model: this.model,
      locale: this.locale,
      modelTierMap: this.modelTierMap,
      parentSignal: effectiveSignal,
      onFileDiff: this.onFileDiff,
      onDiagnostics: this.onDiagnostics,
      onTerminalData: this.onTerminalData,
      onCodeModified: this.onCodeModified,
      anthropicOAuth: this.anthropicOAuth,
      openaiOAuth: this.openaiOAuth,
      openaiAccountId: this.openaiAccountId,
      localOnlyMode: this.localOnlyMode,
      osSandboxConfig: this.osSandboxConfig,
      fileScopePolicy: this.fileScopePolicy,
      isReadOnlyAgent: this.isReadOnly(),
      skipInlineDiagnostics: this.pluginManager
        ? this.pluginManager.hasPlugin('harni.syntax-diagnostics')
        : false,
      askQuestion: this.askUserQuestion
        ? async (qParams) => {
            const prevStatus = this.status;
            this.setStatus('waiting_for_input');
            try {
              return await this.askUserQuestion!(
                this.sessionId,
                {
                  ...qParams,
                  subagentId: this.id,
                  subagentRole: this.role,
                },
                effectiveSignal,
              );
            } finally {
              if (this.status === 'waiting_for_input') {
                this.setStatus(prevStatus === 'waiting_for_input' ? 'running' : prevStatus);
              }
            }
          }
        : undefined,
    };

    const mcpTool = this.definition.enableMcpTools
      ? this.mcpManager?.getTool(toolCall.name)
      : undefined;

    const toolGuardActive = Boolean(
      this.pluginManager &&
        subCtx &&
        this.pluginManager.isPluginEnabled('harni.tool-guard'),
    );
    if (!toolGuardActive && hasActiveFileScope(this.fileScopePolicy)) {
      const canonicalName = this.toolRegistry.resolveToolName(toolCall.name);
      if (isFileScopeCheckedTool(canonicalName)) {
        const normalizedArgs = normalizeToolArguments(
          canonicalName,
          (toolCall.arguments ?? {}) as Record<string, unknown>,
        );
        const rawTargetPath = normalizedArgs.path;
        if (typeof rawTargetPath === 'string' && rawTargetPath.trim().length > 0) {
          const scopeCheck = isPathWritable(
            rawTargetPath.trim(),
            this.workspaceRoot,
            this.fileScopePolicy,
          );
          if (!scopeCheck.allowed) {
            const blockedResult: ToolResult = {
              toolCallId: toolCall.id,
              isError: true,
              output:
                scopeCheck.message ||
                `File '${scopeCheck.normalizedPath}' is outside the allowed file scope.`,
              summary: `Blocked ${toolCall.name} outside file scope: ${scopeCheck.normalizedPath}`,
            };
            this.emit('tool', {
              toolName: toolCall.name,
              summary: blockedResult.summary,
              status: 'error',
            });
            if (options?.recordToolMessage !== false) {
              this.contextManager.addMessage({
                id: `sub_tool_${Date.now()}`,
                role: 'tool',
                name: toolCall.name,
                content: String(blockedResult.output),
                toolCallId: toolCall.id,
                toolResult: blockedResult,
                timestamp: Date.now(),
              });
            }
            return blockedResult;
          }
        }
      }
    }

    let toolResult: ToolResult;

    if (this.pluginManager && subCtx) {
      const canonicalToolName = this.toolRegistry.resolveToolName(toolCall.name);
      const isMcpTool = Boolean(mcpTool);
      const mcpToolAllowedReadOnly =
        isMcpTool && this.mcpManager
          ? this.mcpManager.isToolAllowedForReadOnly(toolCall.name)
          : true;
      const requiresApproval = mcpTool
        ? (this.mcpManager?.getToolRequiresApproval(toolCall.name) ?? false)
        : (this.toolRegistry.getTool(toolCall.name)?.requiresApproval ?? false);

      const toolCtx: ToolCallMiddlewareContext = {
        toolCall,
        canonicalToolName,
        requiresApproval,
        isMcpTool,
        mcpToolAllowedReadOnly:
          this.definition.enableWriteTools === false
            ? mcpToolAllowedReadOnly
            : true,
        metadata: { toolGuardEnabled: toolGuardActive },
      };

      const coreExecutor = async (): Promise<ToolResult> => {
        const liveArgs = (toolCtx.toolCall.arguments ?? {}) as Record<string, unknown>;
        if (mcpTool && this.mcpManager) {
          return await this.mcpManager.callTool(toolCtx.toolCall.name, liveArgs);
        } else {
          return await this.toolRegistry.executeTool(
            toolCtx.toolCall.name,
            liveArgs,
            execContext,
          );
        }
      };

      try {
        toolResult = await this.pluginManager.executeToolWithMiddleware(
          subCtx,
          toolCtx,
          async () => {
            try {
              return await coreExecutor();
            } catch (err: unknown) {
              const errStr = err instanceof Error ? err.message : String(err);
              return {
                toolCallId: toolCall.id,
                isError: true,
                output: `Subagent tool error (${toolCall.name}): ${errStr}`,
                summary: `Failed ${toolCall.name}`,
              };
            }
          },
        );
      } catch (err: unknown) {
        const errStr = err instanceof Error ? err.message : String(err);
        toolResult = {
          toolCallId: toolCall.id,
          isError: true,
          output: `Subagent tool error (${toolCall.name}): ${errStr}`,
          summary: `Failed ${toolCall.name}`,
        };
      }
      toolResult.toolCallId = toolCall.id;

      this.emit('tool', {
        toolName: toolCall.name,
        summary:
          toolResult.summary ||
          (toolResult.isError
            ? `Error: ${toolResult.output}`
            : `Finished ${toolCall.name}`),
        status: toolResult.isError ? 'error' : 'complete',
      });
      this.currentToolSummary = undefined;
    } else if (
      this.definition.enableWriteTools === false &&
      mcpTool &&
      this.mcpManager &&
      !this.mcpManager.isToolAllowedForReadOnly(toolCall.name)
    ) {
      toolResult = {
        toolCallId: toolCall.id,
        isError: true,
        output: 'Tool not permitted for read-only subagent',
        summary: `Permission denied: ${toolCall.name}`,
      };
      this.emit('tool', {
        toolName: toolCall.name,
        summary: `Permission denied: ${toolCall.name}`,
        status: 'error',
      });
    } else {
      // A1 Check: Approval check
      const requiresApproval = mcpTool
        ? (this.mcpManager?.getToolRequiresApproval(toolCall.name) ?? false)
        : (this.toolRegistry.getTool(toolCall.name)?.requiresApproval ?? false);

      let isApproved = true;
      let rejectReason: string | undefined;

      if (requiresApproval) {
        if (!this.requestToolApproval) {
          isApproved = false;
          rejectReason = `User rejected execution of tool '${toolCall.name}'.`;
        } else {
          const approvalRes = await this.requestToolApproval(
            this.sessionId,
            {
              id: toolCall.id,
              name: toolCall.name,
              arguments: (toolCall.arguments || {}) as Record<string, unknown>,
              requiresApproval: true,
              subagentId: this.id,
              subagentRole: this.role,
            },
            effectiveSignal,
          );
          if (!approvalRes.approved) {
            isApproved = false;
            rejectReason = `User rejected execution of tool '${toolCall.name}'. ${approvalRes.feedback ? 'Feedback: ' + approvalRes.feedback : ''}`.trim();
          }
        }
      }

      if (!isApproved) {
        toolResult = {
          toolCallId: toolCall.id,
          isError: true,
          output: rejectReason || `User rejected execution of tool '${toolCall.name}'.`,
          summary: `Rejected ${toolCall.name}`,
        };
        this.emit('tool', {
          toolName: toolCall.name,
          summary: `Rejected ${toolCall.name}`,
          status: 'error',
        });
      } else {
        try {
          if (mcpTool && this.mcpManager) {
            toolResult = await this.mcpManager.callTool(
              toolCall.name,
              (toolCall.arguments || {}) as Record<string, unknown>,
            );
          } else {
            toolResult = await this.toolRegistry.executeTool(
              toolCall.name,
              toolCall.arguments,
              execContext,
            );
          }
          this.emit('tool', {
            toolName: toolCall.name,
            summary: toolResult.summary || `Finished ${toolCall.name}`,
            status: toolResult.isError ? 'error' : 'complete',
          });
        } catch (err: unknown) {
          const errStr = err instanceof Error ? err.message : String(err);
          toolResult = {
            toolCallId: toolCall.id,
            isError: true,
            output: `Subagent tool error (${toolCall.name}): ${errStr}`,
            summary: `Failed ${toolCall.name}`,
          };
          this.emit('tool', {
            toolName: toolCall.name,
            summary: `Error: ${errStr}`,
            status: 'error',
          });
        } finally {
          this.currentToolSummary = undefined;
        }
      }

      const MAX_SUBAGENT_TOOL_OUTPUT_CHARS = 30_000;
      let fallbackOutputStr =
        typeof toolResult.output === 'string'
          ? toolResult.output
          : JSON.stringify(toolResult.output);

      if (fallbackOutputStr.length > MAX_SUBAGENT_TOOL_OUTPUT_CHARS) {
        const truncatedSuffix =
          `\n\n...[Subagent 工具輸出過長 (共 ${fallbackOutputStr.length.toLocaleString()} 字元)，已自動壓縮至安全長度以維護 Token 安全]...\n` +
          fallbackOutputStr.slice(-1000);
        fallbackOutputStr = fallbackOutputStr.slice(0, 28_000) + truncatedSuffix;
        if (typeof toolResult.output === 'string') {
          toolResult.output = fallbackOutputStr;
        }
      }
    }

    toolResult.toolCallId = toolCall.id;

    // Check code modification
    if (!toolResult.isError) {
      const resolvedName = this.toolRegistry.resolveToolName(toolCall.name);
      if (
        resolvedName === 'write_file' ||
        resolvedName === 'edit_file' ||
        resolvedName === 'write_to_file' ||
        resolvedName === 'replace_file_content'
      ) {
        const targetPath = String(
          (toolCall.arguments as Record<string, unknown>)?.path ??
            (toolCall.arguments as Record<string, unknown>)?.TargetFile ??
            (toolCall.arguments as Record<string, unknown>)?.AbsolutePath ??
            '',
        ).trim();
        if (targetPath) {
          this.modifiedFiles.add(targetPath);
        }
        if (AutoTestRunner.isCodeFile(targetPath)) {
          this.codeModified = true;
          this.onCodeModified?.();
        }
      }
    }

    if (options?.recordToolMessage !== false) {
      const toolOutputStr =
        typeof toolResult.output === 'string'
          ? toolResult.output
          : JSON.stringify(toolResult.output);

      const toolMsg: ChatMessage = {
        id: `sub_tool_${Date.now()}`,
        role: 'tool',
        name: toolCall.name,
        content: toolOutputStr,
        toolCallId: toolCall.id,
        toolResult,
        timestamp: Date.now(),
      };
      this.contextManager.addMessage(toolMsg);
    }

    return toolResult;
  }

  private setStatus(newStatus: SubagentStatus): void {
    this.status = newStatus;
    this.updatedAt = Date.now();
    this.emit('status', { status: newStatus, error: this.error });
  }
}
