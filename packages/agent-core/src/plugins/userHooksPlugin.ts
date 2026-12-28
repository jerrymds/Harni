import {
  PluginPriority,
  createDefaultUserHooksConfig,
  matchesHookPattern,
  normalizeUserHookRule,
  type CompletionGateResult,
  type HookEventName,
  type HookExecutionRecord,
  type HookStdinPayload,
  type HookTestRequest,
  type HookTestResponse,
  type NormalizedOsSandboxConfig,
  type NormalizedUserHookRule,
  type NormalizedUserHooksConfig,
  type PostToolUseHookInput,
  type PreToolUseHookInput,
  type StopHookInput,
  type ToolCallMiddlewareContext,
  type ToolCallNext,
  type ToolResult,
  type UserPromptSubmitContext,
  type UserPromptSubmitHookInput,
  type UserPromptSubmitResult,
  type WorkflowPlugin,
  type WorkflowPluginCategory,
  type WorkflowPluginContext,
} from '@harni/types';
import { loadWorkspaceHooks } from '../hooks/hookConfigLoader.js';
import {
  executeUserHook,
  extractTargetFilePathFromToolArgs,
  MAX_HOOK_PAYLOAD_TEXT_CHARS,
  safeTruncateAndRedact,
} from '../hooks/hookRunner.js';
import { normalizeToolArguments, resolveCanonicalToolName } from '../tools/toolAdapter.js';
import {
  hasActiveFileScope,
  isFileScopeCheckedTool,
  isPathWritable,
} from '../utils/fileScopeGuard.js';

export const MAX_HOOK_EXECUTION_HISTORY = 50;

export interface UserHooksPluginOptions {
  getHooksConfig?: () => NormalizedUserHooksConfig;
  getOsSandboxConfig?: () => NormalizedOsSandboxConfig;
}

interface UserHooksTaskState {
  stopHookContinuations: number;
}

export class UserHooksPlugin implements WorkflowPlugin {
  public readonly id = 'harni.user-hooks';
  public readonly name = 'User Lifecycle Hooks Plugin';
  public readonly description =
    'Executes user-configured shell hooks on PreToolUse, PostToolUse, UserPromptSubmit, and Stop events.';
  public readonly priority = PluginPriority.VERIFICATION + 5; // 75 (Stop runs after AutoTestRepairPlugin)
  public readonly toolCallPriority = PluginPriority.GUARD - 5; // 45 (PreToolUse runs before ToolGuardPlugin)
  public readonly category: WorkflowPluginCategory = 'hooks';
  public readonly isBuiltin = true;
  public enabled = true;
  public applyToSubagents = true;

  private recentExecutions: HookExecutionRecord[] = [];

  constructor(private options: UserHooksPluginOptions = {}) {}

  private getConfig(): NormalizedUserHooksConfig {
    return this.options.getHooksConfig?.() ?? createDefaultUserHooksConfig();
  }

  private recordExecution(record: HookExecutionRecord, ctx?: WorkflowPluginContext): void {
    this.recentExecutions.unshift(record);
    if (this.recentExecutions.length > MAX_HOOK_EXECUTION_HISTORY) {
      this.recentExecutions.length = MAX_HOOK_EXECUTION_HISTORY;
    }
    ctx?.emitEvent('hook:executed', record);
  }

  public getRecentExecutions(): HookExecutionRecord[] {
    return this.recentExecutions.map((r) => ({ ...r }));
  }

  public clearRecentExecutions(): void {
    this.recentExecutions = [];
  }

  public getEffectiveRules(
    mainWorkspaceRoot: string,
    event: HookEventName,
    isSubagent: boolean,
  ): NormalizedUserHookRule[] {
    const config = this.getConfig();
    if (!this.enabled || !config.enabled) {
      return [];
    }

    const combined: NormalizedUserHookRule[] = [...config.hooks];
    if (config.allowWorkspaceHooks && mainWorkspaceRoot) {
      const ws = loadWorkspaceHooks(mainWorkspaceRoot, config.defaultTimeoutMs);
      combined.push(...ws.rules);
    }

    return combined.filter((rule) => {
      if (!rule.enabled || rule.event !== event) {
        return false;
      }
      if (isSubagent && !rule.applyToSubagents) {
        return false;
      }
      return true;
    });
  }

  private buildBasePayload(
    ctx: WorkflowPluginContext,
    event: HookEventName,
  ): Omit<HookStdinPayload, 'hook_event_name'> & { hook_event_name: HookEventName } {
    return {
      hook_event_name: event,
      session_id: ctx.sessionId,
      task_id: ctx.taskId,
      cwd: ctx.getWorkspaceRoot(),
      main_workspace_root: ctx.getMainWorkspaceRoot(),
      mode: ctx.taskState?.mode ?? 'code',
      is_subagent: ctx.isSubagent,
      ...(ctx.subagentId ? { subagent_id: ctx.subagentId } : {}),
      ...(ctx.subagentRole ? { subagent_role: ctx.subagentRole } : {}),
      timestamp: Date.now(),
    };
  }

  public async onUserPromptSubmit(
    ctx: WorkflowPluginContext,
    promptCtx: UserPromptSubmitContext,
  ): Promise<UserPromptSubmitResult> {
    if (ctx.isSubagent) {
      return { action: 'allow', prompt: promptCtx.prompt };
    }

    const config = this.getConfig();
    const rules = this.getEffectiveRules(
      ctx.getMainWorkspaceRoot(),
      'UserPromptSubmit',
      false,
    );
    if (rules.length === 0) {
      return { action: 'allow', prompt: promptCtx.prompt };
    }

    let currentPrompt = promptCtx.prompt;
    const additionalContext: string[] = [];
    const systemMessages: string[] = [];
    const osSandboxConfig = this.options.getOsSandboxConfig?.();

    for (const rule of rules) {
      if (!matchesHookPattern(rule.matcher, [currentPrompt, ctx.taskState?.mode ?? 'code'])) {
        continue;
      }

      const payload: UserPromptSubmitHookInput = {
        ...this.buildBasePayload(ctx, 'UserPromptSubmit'),
        hook_event_name: 'UserPromptSubmit',
        prompt: currentPrompt,
        ...(promptCtx.contextFiles?.length ? { context_files: promptCtx.contextFiles } : {}),
        ...(promptCtx.attachmentNames?.length
          ? { attachment_names: promptCtx.attachmentNames }
          : {}),
      };

      const res = await executeUserHook({
        rule,
        payload,
        cwd: ctx.getWorkspaceRoot(),
        runInOsSandbox: config.runInOsSandbox,
        osSandboxConfig,
        signal: ctx.signal,
      });

      this.recordExecution(res.record, ctx);

      if (res.systemMessage) {
        systemMessages.push(res.systemMessage);
      }

      if (res.decision === 'block') {
        return {
          action: 'block',
          reason: res.reason || `Blocked by UserPromptSubmit hook '${rule.name}'.`,
          ...(systemMessages.length > 0 ? { systemMessages } : {}),
        };
      }

      if (res.updatedPrompt !== undefined) {
        currentPrompt = res.updatedPrompt;
      }
      if (res.additionalContext) {
        additionalContext.push(res.additionalContext);
      }
    }

    return {
      action: 'allow',
      prompt: currentPrompt,
      ...(additionalContext.length > 0 ? { additionalContext } : {}),
      ...(systemMessages.length > 0 ? { systemMessages } : {}),
    };
  }

  public async onToolCall(
    ctx: WorkflowPluginContext,
    toolCtx: ToolCallMiddlewareContext,
    next: ToolCallNext,
  ): Promise<ToolResult> {
    const config = this.getConfig();
    if (!this.enabled || !config.enabled) {
      return await next();
    }

    const mainRoot = ctx.getMainWorkspaceRoot();
    const preRules = this.getEffectiveRules(mainRoot, 'PreToolUse', ctx.isSubagent);
    const postRules = this.getEffectiveRules(mainRoot, 'PostToolUse', ctx.isSubagent);

    if (preRules.length === 0 && postRules.length === 0) {
      return await next();
    }

    const candidates = [toolCtx.canonicalToolName, toolCtx.toolCall.name];
    const osSandboxConfig = this.options.getOsSandboxConfig?.();
    const collectedContexts: string[] = [];

    // Phase 1: PreToolUse (runs before ToolGuardPlugin so updatedInput & ask are always guarded)
    let mutatedInput = false;
    let forcedApproval = false;
    let forcedApprovalRuleName = '';

    for (const rule of preRules) {
      if (!matchesHookPattern(rule.matcher, candidates)) {
        continue;
      }

      const currentArgs = (toolCtx.toolCall.arguments ?? {}) as Record<string, unknown>;
      const filePath = extractTargetFilePathFromToolArgs(currentArgs);

      const payload: PreToolUseHookInput = {
        ...this.buildBasePayload(ctx, 'PreToolUse'),
        hook_event_name: 'PreToolUse',
        tool_call_id: toolCtx.toolCall.id,
        tool_name: toolCtx.toolCall.name,
        canonical_tool_name: toolCtx.canonicalToolName,
        tool_input: currentArgs,
        is_mcp_tool: toolCtx.isMcpTool,
        requires_approval: toolCtx.requiresApproval,
        ...(filePath ? { file_path: filePath } : {}),
      };

      const res = await executeUserHook({
        rule,
        payload,
        cwd: ctx.getWorkspaceRoot(),
        runInOsSandbox: config.runInOsSandbox,
        osSandboxConfig,
        signal: ctx.signal,
      });

      this.recordExecution(res.record, ctx);

      if (res.additionalContext) {
        collectedContexts.push(`[PreToolUse:${rule.name}] ${res.additionalContext}`);
      }

      if (res.decision === 'block') {
        const reason = res.reason || `Blocked by PreToolUse hook '${rule.name}'.`;
        return {
          toolCallId: toolCtx.toolCall.id,
          isError: true,
          output: `Blocked by PreToolUse hook (${rule.name}): ${reason}`,
          summary: `Blocked by hook (${rule.name}): ${toolCtx.toolCall.name}`,
        };
      }

      if (res.updatedInput) {
        const mergedArgs: Record<string, unknown> = {
          ...currentArgs,
          ...res.updatedInput,
        };
        const nextArgs = toolCtx.isMcpTool
          ? mergedArgs
          : normalizeToolArguments(toolCtx.canonicalToolName, mergedArgs);
        toolCtx.toolCall = {
          ...toolCtx.toolCall,
          arguments: nextArgs,
        };
        mutatedInput = true;

        // Defense-in-depth FileScopeGuard check after a hook rewrites tool arguments
        const fileScopePolicy = ctx.getFileScopePolicy?.();
        const canonicalName = resolveCanonicalToolName(toolCtx.canonicalToolName);
        if (hasActiveFileScope(fileScopePolicy) && isFileScopeCheckedTool(canonicalName)) {
          const rewrittenPath = extractTargetFilePathFromToolArgs(nextArgs);
          if (rewrittenPath) {
            const scopeCheck = isPathWritable(
              rewrittenPath,
              ctx.getWorkspaceRoot(),
              fileScopePolicy,
            );
            if (!scopeCheck.allowed) {
              return {
                toolCallId: toolCtx.toolCall.id,
                isError: true,
                output:
                  scopeCheck.message ||
                  `Hook-modified path '${scopeCheck.normalizedPath}' is outside the allowed file scope.`,
                summary: `Blocked hook-modified ${toolCtx.toolCall.name} outside file scope`,
              };
            }
          }
        }
      }

      if (res.decision === 'ask') {
        toolCtx.requiresApproval = true;
        if (toolCtx.metadata) {
          toolCtx.metadata.forceApproval = true;
        }
        forcedApproval = true;
        forcedApprovalRuleName = rule.name;
      }
    }

    if ((mutatedInput || forcedApproval) && !ctx.isSubagent) {
      ctx.emitEvent('tool:request', {
        id: toolCtx.toolCall.id,
        name: toolCtx.toolCall.name,
        arguments: toolCtx.toolCall.arguments,
        requiresApproval: toolCtx.requiresApproval,
        sessionId: ctx.sessionId,
        taskId: ctx.taskId,
      });
    }

    // Fallback approval prompt only when ToolGuardPlugin is manually disabled.
    if (
      forcedApproval &&
      toolCtx.metadata?.toolGuardEnabled === false &&
      ctx.requestToolApproval
    ) {
      const approval = await ctx.requestToolApproval(toolCtx.toolCall, { force: true });
      if (!approval.approved) {
        const feedback = approval.feedback ? ` Feedback: ${approval.feedback}` : '';
        return {
          toolCallId: toolCtx.toolCall.id,
          isError: true,
          output: `User rejected execution of tool '${toolCtx.toolCall.name}' requested by PreToolUse hook (${forcedApprovalRuleName}).${feedback}`,
          summary: `Rejected hook approval (${forcedApprovalRuleName}): ${toolCtx.toolCall.name}`,
        };
      }
    }

    // Phase 2: Execute downstream guards (ToolGuardPlugin) and tool
    const result = await next();

    // Skip PostToolUse if ToolGuardPlugin blocked execution (tool never ran)
    if (toolCtx.metadata.toolBlockedByGuard === true) {
      return result;
    }

    // Phase 3: PostToolUse
    let postBlockedFeedback: string[] = [];
    if (postRules.length > 0) {
      const argsAfter = (toolCtx.toolCall.arguments ?? {}) as Record<string, unknown>;
      const filePathAfter = extractTargetFilePathFromToolArgs(argsAfter);
      const rawOutputStr =
        typeof result.output === 'string'
          ? result.output
          : JSON.stringify(result.output ?? '');
      const sanitizedOutput = safeTruncateAndRedact(
        rawOutputStr,
        MAX_HOOK_PAYLOAD_TEXT_CHARS,
      );

      for (const rule of postRules) {
        if (!matchesHookPattern(rule.matcher, candidates)) {
          continue;
        }

        const payload: PostToolUseHookInput = {
          ...this.buildBasePayload(ctx, 'PostToolUse'),
          hook_event_name: 'PostToolUse',
          tool_call_id: toolCtx.toolCall.id,
          tool_name: toolCtx.toolCall.name,
          canonical_tool_name: toolCtx.canonicalToolName,
          tool_input: argsAfter,
          is_mcp_tool: toolCtx.isMcpTool,
          ...(filePathAfter ? { file_path: filePathAfter } : {}),
          tool_result: {
            is_error: Boolean(result.isError),
            output: sanitizedOutput,
            ...(result.summary ? { summary: result.summary } : {}),
          },
        };

        const res = await executeUserHook({
          rule,
          payload,
          cwd: ctx.getWorkspaceRoot(),
          runInOsSandbox: config.runInOsSandbox,
          osSandboxConfig,
          signal: ctx.signal,
        });

        this.recordExecution(res.record, ctx);

        if (res.additionalContext) {
          collectedContexts.push(`[PostToolUse:${rule.name}] ${res.additionalContext}`);
        }

        if (res.decision === 'block') {
          const reason = res.reason || `Feedback from PostToolUse hook '${rule.name}'.`;
          postBlockedFeedback.push(
            `[PostToolUse Hook Feedback (${rule.name})]: ${reason}`,
          );
        }
      }
    }

    if (collectedContexts.length > 0 || postBlockedFeedback.length > 0) {
      const additions = [...collectedContexts, ...postBlockedFeedback].join('\n\n');
      const currentOutput =
        typeof result.output === 'string'
          ? result.output
          : JSON.stringify(result.output ?? '');
      result.output = currentOutput ? `${currentOutput}\n\n${additions}` : additions;
      if (postBlockedFeedback.length > 0) {
        result.isError = true;
      }
    }

    return result;
  }

  public async onBeforeComplete(
    ctx: WorkflowPluginContext,
  ): Promise<CompletionGateResult> {
    if (ctx.isSubagent) {
      return { action: 'allow' };
    }

    const config = this.getConfig();
    const rules = this.getEffectiveRules(ctx.getMainWorkspaceRoot(), 'Stop', false);
    if (rules.length === 0) {
      return { action: 'allow' };
    }

    const state = ctx.getPluginState<UserHooksTaskState>(this.id, () => ({
      stopHookContinuations: 0,
    }));

    const messages = ctx.getMessages();
    let finalResponse = '';
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i];
      if (msg && msg.role === 'assistant' && msg.content.trim().length > 0) {
        finalResponse = safeTruncateAndRedact(msg.content, MAX_HOOK_PAYLOAD_TEXT_CHARS);
        break;
      }
    }

    const mode = ctx.taskState?.mode ?? 'code';
    const modifiedFiles = ctx.getModifiedFiles?.() ?? [];
    const osSandboxConfig = this.options.getOsSandboxConfig?.();

    for (const rule of rules) {
      if (!matchesHookPattern(rule.matcher, [mode])) {
        continue;
      }

      const payload: StopHookInput = {
        ...this.buildBasePayload(ctx, 'Stop'),
        hook_event_name: 'Stop',
        stop_hook_active: state.stopHookContinuations > 0,
        stop_hook_attempts: state.stopHookContinuations,
        final_response: finalResponse,
        modified_files: modifiedFiles,
        current_turn: ctx.taskState?.currentTurn ?? 0,
        max_turns: ctx.taskState?.maxTurns ?? 0,
      };

      const res = await executeUserHook({
        rule,
        payload,
        cwd: ctx.getWorkspaceRoot(),
        runInOsSandbox: config.runInOsSandbox,
        osSandboxConfig,
        signal: ctx.signal,
      });

      if (res.decision === 'block') {
        const reason = res.reason || `Stop hook '${rule.name}' requested continuation.`;
        if (state.stopHookContinuations < config.maxStopContinuations) {
          state.stopHookContinuations += 1;
          const continuedRecord: HookExecutionRecord = {
            ...res.record,
            outcome: 'continued',
          };
          this.recordExecution(continuedRecord, ctx);

          return {
            action: 'continue_loop',
            reason,
            injectedMessages: [
              {
                id: `msg_stop_hook_${Date.now()}`,
                role: 'user',
                content: `[Stop Hook Blocked Completion (${rule.name})]\n${reason}\n\nPlease address this feedback before completing the task.`,
                timestamp: Date.now(),
              },
            ],
          };
        }

        this.recordExecution(res.record, ctx);
        return {
          action: 'allow',
          appendedMessages: [
            {
              id: `msg_stop_hook_cap_${Date.now()}`,
              role: 'assistant',
              content: `⚠️ Stop hook (${rule.name}) requested continuation, but reached the safety limit (${config.maxStopContinuations}). Completing task to prevent an infinite loop.`,
              timestamp: Date.now(),
            },
          ],
        };
      }

      this.recordExecution(res.record, ctx);
    }

    return { action: 'allow' };
  }

  public async testHookRule(
    request: HookTestRequest,
    workspaceRoot: string,
  ): Promise<HookTestResponse> {
    const config = this.getConfig();
    const normalized = normalizeUserHookRule(request.rule, {
      defaultTimeoutMs: config.defaultTimeoutMs,
      source: request.rule.source ?? 'global',
    });
    if (!normalized) {
      throw new Error('Invalid hook rule payload for testing.');
    }

    const sampleToolName = request.sampleToolName?.trim() || 'run_command';
    const sampleToolInput =
      request.sampleToolInput && typeof request.sampleToolInput === 'object'
        ? request.sampleToolInput
        : { command: 'echo "harni hook test"' };
    const sampleFilePath = extractTargetFilePathFromToolArgs(sampleToolInput);
    const now = Date.now();

    let payload: HookStdinPayload;
    switch (normalized.event) {
      case 'PreToolUse':
        payload = {
          hook_event_name: 'PreToolUse',
          session_id: 'hook_test_session',
          task_id: 'hook_test_task',
          cwd: workspaceRoot,
          main_workspace_root: workspaceRoot,
          mode: 'code',
          is_subagent: false,
          timestamp: now,
          tool_call_id: 'test_call_1',
          tool_name: sampleToolName,
          canonical_tool_name: resolveCanonicalToolName(sampleToolName),
          tool_input: sampleToolInput,
          is_mcp_tool: false,
          requires_approval: false,
          ...(sampleFilePath ? { file_path: sampleFilePath } : {}),
        };
        break;
      case 'PostToolUse':
        payload = {
          hook_event_name: 'PostToolUse',
          session_id: 'hook_test_session',
          task_id: 'hook_test_task',
          cwd: workspaceRoot,
          main_workspace_root: workspaceRoot,
          mode: 'code',
          is_subagent: false,
          timestamp: now,
          tool_call_id: 'test_call_1',
          tool_name: sampleToolName,
          canonical_tool_name: resolveCanonicalToolName(sampleToolName),
          tool_input: sampleToolInput,
          is_mcp_tool: false,
          ...(sampleFilePath ? { file_path: sampleFilePath } : {}),
          tool_result: {
            is_error: false,
            output: 'Sample tool output from Harni hook test runner.',
            summary: `Executed ${sampleToolName}`,
          },
        };
        break;
      case 'UserPromptSubmit':
        payload = {
          hook_event_name: 'UserPromptSubmit',
          session_id: 'hook_test_session',
          task_id: 'hook_test_task',
          cwd: workspaceRoot,
          main_workspace_root: workspaceRoot,
          mode: 'code',
          is_subagent: false,
          timestamp: now,
          prompt: request.samplePrompt?.trim() || 'Sample user prompt for hook testing.',
        };
        break;
      case 'Stop':
        payload = {
          hook_event_name: 'Stop',
          session_id: 'hook_test_session',
          task_id: 'hook_test_task',
          cwd: workspaceRoot,
          main_workspace_root: workspaceRoot,
          mode: 'code',
          is_subagent: false,
          timestamp: now,
          stop_hook_active: false,
          stop_hook_attempts: 0,
          final_response:
            request.sampleFinalResponse?.trim() || 'Sample completed assistant response.',
          modified_files: [],
          current_turn: 1,
          max_turns: 30,
        };
        break;
    }

    const res = await executeUserHook({
      rule: normalized,
      payload,
      cwd: workspaceRoot,
      envOverrides: { HARNI_HOOK_TEST: '1' },
      runInOsSandbox: config.runInOsSandbox,
      osSandboxConfig: this.options.getOsSandboxConfig?.(),
    });

    return {
      success: true,
      execution: res.record,
      parsed: {
        decision: res.decision,
        ...(res.reason ? { reason: res.reason } : {}),
        ...(res.systemMessage ? { systemMessage: res.systemMessage } : {}),
        ...(res.additionalContext ? { additionalContext: res.additionalContext } : {}),
        ...(res.updatedInput ? { updatedInput: res.updatedInput } : {}),
        ...(res.updatedPrompt !== undefined ? { updatedPrompt: res.updatedPrompt } : {}),
      },
    };
  }
}
