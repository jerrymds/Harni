import * as path from 'node:path';
import * as crypto from 'node:crypto';
import * as os from 'node:os';
import {
  PluginPriority,
  type ChatMessage,
  type HarnessExperience,
  type MemoryItem,
  type MemoryLearningMode,
  type SystemPromptSection,
  type ToolCallMiddlewareContext,
  type ToolCallNext,
  type ToolResult,
  type WorkflowPlugin,
  type WorkflowPluginCategory,
  type WorkflowPluginContext,
} from '@harni/types';
import { ExperienceManager } from '../harness/experienceManager.js';
import { formatExperiencesForPrompt } from '../harness/experienceFormat.js';
import type { GitCheckpointService } from '../git/gitCheckpointService.js';
import type { AutoTestPluginState } from './autoTestRepairPlugin.js';
import type { MemoryService } from '../memory/memoryService.js';
import {
  MemoryReflector,
  type ReflectionApprovalRejection,
  type ReflectionInput,
  type ReflectionQuestionDecision,
} from '../memory/memoryReflector.js';

export interface ExperienceLearningPluginOptions {
  workspaceRoot: string;
  storageDir?: string;
  getIsEnabled: () => boolean;
  experienceManagersByRoot?: Map<string, ExperienceManager>;
  memoryService?: MemoryService;
  gitCheckpointService?: GitCheckpointService;
  getLearningMode?: () => MemoryLearningMode;
}

export interface ExperiencePluginState {
  cachedExperiences?: HarnessExperience[];
  cachedMemorySection?: string;
  injectedMemoryIds: Set<string>;
  jitInjectedCount?: number;
  jitInjectedChars?: number;
  successfulActions: string[];
  encounteredErrors: string[];
  modifiedFiles: Set<string>;
  approvalRejections: ReflectionApprovalRejection[];
  questionDecisions: ReflectionQuestionDecision[];
  experienceSaved?: boolean;
  pendingExperiencePromise?: Promise<void>;
}

const MAX_JIT_ITEMS_PER_TASK = 6;
const MAX_JIT_CHARS_PER_TASK = 2400;

const IGNORED_REJECTION_FEEDBACKS = new Set([
  'Task cancelled by user',
  'Superseded by new prompt',
]);

const JIT_MEMORY_TOOLS = new Set([
  'read_file',
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
]);

function formatJitMemoryBlock(items: MemoryItem[], maxChars = 800): string {
  if (items.length === 0) return '';
  const header = '==== RELATED WORKSPACE MEMORIES (JIT) ====';
  const lines: string[] = [header];
  for (const item of items) {
    const title = item.title.replace(/[\r\n\t]+/g, ' ').trim();
    const content = item.content.replace(/\s+/g, ' ').trim();
    const entry = `- [${item.category.toUpperCase()}] **${title}**: ${content}`;
    const candidate = [...lines, entry].join('\n');
    if (candidate.length <= maxChars) {
      lines.push(entry);
    } else if (lines.length === 1) {
      const available = maxChars - header.length - 2;
      if (available > 20) {
        lines.push(`${entry.slice(0, available - 1)}…`);
      }
      break;
    } else {
      break;
    }
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

function parsePorcelainStatusPaths(stdout: string): string[] {
  const files: string[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim()) continue;
    let pathPart = line.replace(/^[ MARCUD?!]{1,2}\s+/, '').trim();
    if (!pathPart) continue;
    const arrowIdx = pathPart.indexOf(' -> ');
    if (arrowIdx !== -1) {
      pathPart = pathPart.slice(arrowIdx + 4).trim();
    }
    if (pathPart.startsWith('"') && pathPart.endsWith('"') && pathPart.length >= 2) {
      pathPart = pathPart.slice(1, -1);
    }
    if (pathPart) {
      files.push(pathPart);
    }
  }
  return files;
}

function buildConversationExcerpt(messages: ChatMessage[], maxChars = 3000): string {
  const chunks: string[] = [];
  let total = 0;

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) continue;
    const content = typeof msg.content === 'string' ? msg.content.trim() : '';
    if (!content || content.startsWith('[SYSTEM_NOTIFICATION')) continue;

    const snippet = content.length > 600 ? `${content.slice(0, 600)}…` : content;
    const line = `[${msg.role}]: ${snippet}`;
    if (total + line.length > maxChars && chunks.length > 0) {
      break;
    }
    chunks.unshift(line);
    total += line.length + 2;
  }

  return chunks.join('\n\n').slice(0, maxChars);
}

export class ExperienceLearningPlugin implements WorkflowPlugin {
  public readonly id = 'harni.experience-learning';
  public readonly name = 'Experience Learning Plugin';
  public readonly description =
    'Captures successful actions, errors, and resolutions to synthesize reusable experiences.';
  public readonly priority = PluginPriority.CONTEXT;
  public readonly category: WorkflowPluginCategory = 'context';
  public readonly isBuiltin = true;
  public enabled = true;
  public applyToSubagents = true;

  private primaryExperienceManager?: ExperienceManager;
  private experienceManagersByRoot: Map<string, ExperienceManager>;
  private pendingPromisesBySession = new Map<string, Promise<void>>();
  private memoryService?: MemoryService;
  private memoryReflector?: MemoryReflector;

  constructor(private options: ExperienceLearningPluginOptions) {
    this.memoryService = options.memoryService;
    this.memoryReflector = options.memoryService
      ? new MemoryReflector(options.memoryService)
      : undefined;
    this.experienceManagersByRoot =
      this.options.experienceManagersByRoot ?? new Map<string, ExperienceManager>();
    if (!this.memoryService && this.options.getIsEnabled()) {
      this.primaryExperienceManager = this.getExperienceManagerForRoot(
        this.options.workspaceRoot,
      );
    }
  }

  public setMemoryService(memoryService?: MemoryService): void {
    this.memoryService = memoryService;
    this.memoryReflector = memoryService ? new MemoryReflector(memoryService) : undefined;
  }

  private getOrInitState(ctx: WorkflowPluginContext): ExperiencePluginState {
    const state = ctx.getPluginState<ExperiencePluginState>(this.id, () => ({
      injectedMemoryIds: new Set<string>(),
      successfulActions: [],
      encounteredErrors: [],
      modifiedFiles: new Set<string>(),
      approvalRejections: [],
      questionDecisions: [],
    }));
    if (!state.injectedMemoryIds) state.injectedMemoryIds = new Set<string>();
    if (!state.approvalRejections) state.approvalRejections = [];
    if (!state.questionDecisions) state.questionDecisions = [];
    return state;
  }

  public getPrimaryExperienceManager(): ExperienceManager | undefined {
    if (!this.primaryExperienceManager && this.options.getIsEnabled()) {
      this.primaryExperienceManager = this.getExperienceManagerForRoot(
        this.options.workspaceRoot,
      );
    }
    return this.primaryExperienceManager;
  }

  public recordModifiedFile(ctx: WorkflowPluginContext, filePath: string): void {
    const state = this.getOrInitState(ctx);
    state.modifiedFiles.add(filePath);
  }

  public recordApprovalFeedback(
    ctx: WorkflowPluginContext,
    entry: ReflectionApprovalRejection,
  ): void {
    const feedback = entry.feedback?.trim();
    if (!feedback || IGNORED_REJECTION_FEEDBACKS.has(feedback)) {
      return;
    }
    const state = this.getOrInitState(ctx);
    state.approvalRejections.push({
      toolName: entry.toolName,
      argumentsSummary: entry.argumentsSummary,
      feedback,
    });
    if (state.approvalRejections.length > 10) {
      state.approvalRejections.shift();
    }
  }

  public recordQuestionDecision(
    ctx: WorkflowPluginContext,
    entry: ReflectionQuestionDecision,
  ): void {
    if (entry.customInput === 'Task cancelled by user') {
      return;
    }
    const cleanAnswers = entry.answers.map((a) => a.trim()).filter(Boolean);
    const customInput = entry.customInput?.trim() || undefined;
    if (cleanAnswers.length === 0 && !customInput) {
      return;
    }
    const state = this.getOrInitState(ctx);
    state.questionDecisions.push({
      question: entry.question,
      answers: cleanAnswers,
      ...(customInput ? { customInput } : {}),
    });
    if (state.questionDecisions.length > 10) {
      state.questionDecisions.shift();
    }
  }

  public getExperienceManagerForRoot(rootPath: string): ExperienceManager | undefined {
    if (!this.options.getIsEnabled() && !this.enabled) return undefined;
    const resolvedRoot = path.resolve(rootPath);
    let mgr = this.experienceManagersByRoot.get(resolvedRoot);
    if (mgr) {
      this.experienceManagersByRoot.delete(resolvedRoot);
      this.experienceManagersByRoot.set(resolvedRoot, mgr);
      return mgr;
    }

    const MAX_EXPERIENCE_MANAGERS = 20;
    while (this.experienceManagersByRoot.size >= MAX_EXPERIENCE_MANAGERS) {
      let evicted = false;
      for (const [key, val] of this.experienceManagersByRoot.entries()) {
        if (val !== this.primaryExperienceManager) {
          this.experienceManagersByRoot.delete(key);
          evicted = true;
          break;
        }
      }
      if (!evicted) break;
    }

    const hash = crypto
      .createHash('sha1')
      .update(resolvedRoot)
      .digest('hex')
      .slice(0, 12);
    const storage = path.join(
      this.options.storageDir || path.join(os.homedir(), '.harni', 'experiences'),
      hash,
    );
    mgr = new ExperienceManager({ storageDir: storage, maxRetained: 200 });
    this.experienceManagersByRoot.set(resolvedRoot, mgr);
    return mgr;
  }

  public async getCachedExperiences(
    ctx: WorkflowPluginContext,
  ): Promise<HarnessExperience[]> {
    if (!this.options.getIsEnabled() || !this.enabled) return [];
    const state = this.getOrInitState(ctx);

    if (state.cachedExperiences) {
      return state.cachedExperiences;
    }

    const targetRoot = ctx.getMainWorkspaceRoot() || ctx.getWorkspaceRoot();
    const userMessages = ctx.getMessages().filter((m) => m.role === 'user');
    const lastUserMsg = userMessages[userMessages.length - 1];
    const currentPrompt =
      ctx.taskState?.prompt?.trim() || (lastUserMsg ? lastUserMsg.content : '');

    if (this.memoryService) {
      try {
        const { pinned, relevant } = await this.memoryService.getPromptMemoriesAsync(
          targetRoot,
          currentPrompt,
          { sessionId: ctx.sessionId, taskId: ctx.taskId },
        );
        const combined = [...pinned, ...relevant];
        for (const item of combined) {
          state.injectedMemoryIds.add(item.id);
        }
        state.cachedExperiences = this.memoryService.toHarnessExperiences(combined);
        state.cachedMemorySection = this.memoryService.formatMemoriesForPrompt({
          pinned,
          relevant,
        });
      } catch (expErr) {
        console.warn('[ExperienceLearningPlugin] Failed to retrieve memories:', expErr);
        state.cachedExperiences = [];
        state.cachedMemorySection = '';
      }
      return state.cachedExperiences;
    }

    const expManager =
      this.getExperienceManagerForRoot(targetRoot) ?? this.primaryExperienceManager;
    if (!expManager) {
      state.cachedExperiences = [];
      return [];
    }

    try {
      state.cachedExperiences = await expManager.searchExperiences({
        query: currentPrompt,
        limit: 3,
      });
    } catch (expErr) {
      console.warn('[ExperienceLearningPlugin] Failed to retrieve experiences:', expErr);
      state.cachedExperiences = [];
    }

    return state.cachedExperiences;
  }

  public async onBuildSystemPrompt(
    ctx: WorkflowPluginContext,
  ): Promise<SystemPromptSection[]> {
    if (ctx.isSubagent || !this.enabled || !this.options.getIsEnabled()) {
      return [];
    }

    if (this.memoryService) {
      await this.getCachedExperiences(ctx);
      const state = this.getOrInitState(ctx);
      const formattedMemory = state.cachedMemorySection?.trim() ?? '';
      if (!formattedMemory) {
        return [];
      }
      return [
        {
          id: 'harni.experiences',
          content: formattedMemory,
          order: 80,
        },
      ];
    }

    const experiences = await this.getCachedExperiences(ctx);
    if (!experiences || experiences.length === 0) {
      return [];
    }

    const formatted = formatExperiencesForPrompt(experiences);
    if (!formatted || !formatted.trim()) {
      return [];
    }

    return [
      {
        id: 'harni.experiences',
        content: formatted.trim(),
        order: 80,
      },
    ];
  }

  public async onToolCall(
    ctx: WorkflowPluginContext,
    toolCtx: ToolCallMiddlewareContext,
    next: ToolCallNext,
  ): Promise<ToolResult> {
    const result = await next();

    const state = this.getOrInitState(ctx);

    if (!result.isError) {
      const toolSummary =
        result.summary || `${toolCtx.canonicalToolName} executed successfully`;
      state.successfulActions.push(toolSummary);
      if (state.successfulActions.length > 15) {
        state.successfulActions.shift();
      }

      const targetPath = String(
        toolCtx.toolCall.arguments.path ??
          toolCtx.toolCall.arguments.TargetFile ??
          toolCtx.toolCall.arguments.AbsolutePath ??
          '',
      ).trim();

      const writingTools = [
        'write_file',
        'edit_file',
        'write_to_file',
        'replace_file_content',
      ];
      if (writingTools.includes(toolCtx.canonicalToolName) && targetPath) {
        state.modifiedFiles.add(targetPath);
      }

      if (
        toolCtx.canonicalToolName === 'memory_save' ||
        toolCtx.canonicalToolName === 'memory_forget'
      ) {
        state.cachedExperiences = undefined;
        state.cachedMemorySection = undefined;
      }

      if (
        this.memoryService &&
        this.enabled &&
        this.options.getIsEnabled() &&
        JIT_MEMORY_TOOLS.has(toolCtx.canonicalToolName) &&
        targetPath &&
        typeof result.output === 'string'
      ) {
        const usedCount = state.jitInjectedCount ?? 0;
        const usedChars = state.jitInjectedChars ?? 0;
        const remainingItems = MAX_JIT_ITEMS_PER_TASK - usedCount;
        const remainingChars = MAX_JIT_CHARS_PER_TASK - usedChars;

        if (remainingItems > 0 && remainingChars > 0) {
          const targetRoot = ctx.getMainWorkspaceRoot() || ctx.getWorkspaceRoot();
          const linked = this.memoryService.getFileLinkedMemories(
            targetRoot,
            targetPath,
            state.injectedMemoryIds,
            Math.min(2, remainingItems),
          );
          if (linked.length > 0) {
            const jitBlock = formatJitMemoryBlock(linked, Math.min(800, remainingChars));
            if (jitBlock) {
              for (const item of linked) {
                state.injectedMemoryIds.add(item.id);
              }
              state.jitInjectedCount = usedCount + linked.length;
              state.jitInjectedChars = usedChars + jitBlock.length;
              return {
                ...result,
                output: `${result.output}\n\n${jitBlock}`,
              };
            }
          }
        }
      }
    } else {
      const errSummary =
        result.summary ||
        (typeof result.output === 'string'
          ? result.output.slice(0, 200)
          : `Error executing ${toolCtx.canonicalToolName}`);
      state.encounteredErrors.push(errSummary);
      if (state.encounteredErrors.length > 5) {
        state.encounteredErrors.shift();
      }
    }

    return result;
  }

  public async onTaskCompleted(ctx: WorkflowPluginContext): Promise<void> {
    if (ctx.isSubagent || !this.options.getIsEnabled() || !this.enabled) return;

    const mode: MemoryLearningMode = this.options.getLearningMode
      ? this.options.getLearningMode()
      : 'auto';
    if (mode === 'manual') return;

    const state = this.getOrInitState(ctx);
    if (state.experienceSaved) return;

    if (this.memoryService) {
      state.experienceSaved = true;
      const promise = this.autoReflectAndSaveMemory(ctx, state, mode);
      state.pendingExperiencePromise = promise;
      this.pendingPromisesBySession.set(ctx.sessionId, promise);
      return;
    }

    if (state.modifiedFiles.size === 0) return;

    state.experienceSaved = true;
    const promise = this.autoSynthesizeAndSaveExperience(ctx, state);
    state.pendingExperiencePromise = promise;
    this.pendingPromisesBySession.set(ctx.sessionId, promise);
  }

  public async awaitPendingSaves(sessionId?: string): Promise<void> {
    if (sessionId) {
      const promise = this.pendingPromisesBySession.get(sessionId);
      if (promise) {
        try {
          await promise;
        } catch {
          // Non-blocking
        }
        this.pendingPromisesBySession.delete(sessionId);
      }
      return;
    }

    const promises = Array.from(this.pendingPromisesBySession.values());
    this.pendingPromisesBySession.clear();
    await Promise.allSettled(promises);
  }

  private async autoReflectAndSaveMemory(
    ctx: WorkflowPluginContext,
    state: ExperiencePluginState,
    mode: MemoryLearningMode,
  ): Promise<void> {
    if (!this.memoryService) return;
    const reflector = this.memoryReflector ?? new MemoryReflector(this.memoryService);
    this.memoryReflector = reflector;

    const targetRoot = ctx.getMainWorkspaceRoot() || ctx.getWorkspaceRoot();
    const workspaceRoot = ctx.getWorkspaceRoot();

    try {
      const messages = ctx.getMessages();
      const userMessages = messages.filter((m) => m.role === 'user');
      const lastUserMsg = userMessages[userMessages.length - 1];
      const taskDescription =
        ctx.taskState?.prompt?.trim() || (lastUserMsg ? lastUserMsg.content : '');
      if (!taskDescription.trim()) return;

      const autoTestState = ctx.getPluginState<AutoTestPluginState>('harni.auto-test-repair');
      const mergedErrors = Array.from(
        new Set([
          ...state.encounteredErrors,
          ...(autoTestState?.encounteredErrors ?? []),
        ]),
      );
      const autoTestRetries = autoTestState?.autoTestRetries ?? 0;

      const mergedModifiedFiles = new Set<string>(state.modifiedFiles);
      let gitDiffStat = '';
      let gitDiffExcerpt = '';
      let gitCommit = '';

      if (this.options.gitCheckpointService) {
        const gitSvc = this.options.gitCheckpointService;
        const isRepo = await gitSvc.isGitRepo(workspaceRoot);
        if (isRepo) {
          gitCommit = await gitSvc.getHeadCommit(workspaceRoot);
          const statusRes = await gitSvc.runGit(
            ['status', '--porcelain'],
            workspaceRoot,
            5000,
          );
          if (statusRes.exitCode === 0 && statusRes.stdout) {
            for (const filePath of parsePorcelainStatusPaths(statusRes.stdout)) {
              mergedModifiedFiles.add(filePath);
            }
          }

          let statRes = await gitSvc.runGit(['diff', '--stat', 'HEAD'], workspaceRoot, 5000);
          if (statRes.exitCode !== 0) {
            statRes = await gitSvc.runGit(['diff', '--stat'], workspaceRoot, 5000);
          }
          if (statRes.exitCode === 0 && statRes.stdout) {
            gitDiffStat = statRes.stdout;
          }

          let diffRes = await gitSvc.runGit(['diff', 'HEAD'], workspaceRoot, 5000);
          if (diffRes.exitCode !== 0) {
            diffRes = await gitSvc.runGit(['diff'], workspaceRoot, 5000);
          }
          if (diffRes.exitCode === 0 && diffRes.stdout) {
            gitDiffExcerpt = diffRes.stdout.slice(0, 4000);
          }
        }
      }

      const conversationExcerpt = buildConversationExcerpt(messages, 3000);

      const input: ReflectionInput = {
        workspaceRoot: targetRoot,
        sessionId: ctx.sessionId,
        ...(gitCommit ? { gitCommit } : {}),
        taskDescription,
        modifiedFiles: Array.from(mergedModifiedFiles),
        ...(gitDiffStat ? { gitDiffStat } : {}),
        ...(gitDiffExcerpt ? { gitDiffExcerpt } : {}),
        successfulActions: [...state.successfulActions],
        encounteredErrors: mergedErrors,
        autoTestRetries,
        approvalRejections: [...state.approvalRejections],
        questionDecisions: [...state.questionDecisions],
        ...(conversationExcerpt ? { conversationExcerpt } : {}),
      };

      if (!reflector.hasHighSignal(input)) {
        return;
      }

      const result = await reflector.reflectAndConsolidate(input, {
        mode,
        llmCaller: ctx.invokeFastLLM
          ? (prompt, systemPrompt) => ctx.invokeFastLLM!(prompt, systemPrompt)
          : undefined,
      });

      if (result.learnedMemories.length > 0) {
        ctx.emitEvent('memory:learned', {
          sessionId: ctx.sessionId,
          taskId: ctx.taskId,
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
    } catch (expErr) {
      console.warn(
        '[ExperienceLearningPlugin] Failed to reflect and save memory:',
        expErr,
      );
    }
  }

  private async autoSynthesizeAndSaveExperience(
    ctx: WorkflowPluginContext,
    state: ExperiencePluginState,
  ): Promise<void> {
    const targetRoot = ctx.getMainWorkspaceRoot() || ctx.getWorkspaceRoot();

    const expManager =
      this.getExperienceManagerForRoot(targetRoot) ?? this.primaryExperienceManager;
    if (!expManager) return;

    try {
      const userMessages = ctx.getMessages().filter((m) => m.role === 'user');
      const lastUserMsg = userMessages[userMessages.length - 1];
      const taskDescription =
        ctx.taskState?.prompt?.trim() || (lastUserMsg ? lastUserMsg.content : '');
      if (!taskDescription.trim()) return;

      const synthesized = expManager.synthesizeFromResolution({
        taskDescription,
        successfulActions: [...state.successfulActions],
        encounteredErrors: [...state.encounteredErrors],
        keyFiles: Array.from(state.modifiedFiles),
      });

      await expManager.saveExperience(synthesized);
    } catch (expErr) {
      console.warn(
        '[ExperienceLearningPlugin] Failed to auto-synthesize and save experience:',
        expErr,
      );
    }
  }
}
