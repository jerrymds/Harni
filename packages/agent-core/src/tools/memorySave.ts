import type { MemorySaveParams, ToolParametersSchema, ToolResult } from '@harni/types';
import { BaseTool, type ToolExecutionContext } from './baseTool.js';

export class MemorySaveTool extends BaseTool<MemorySaveParams> {
  public readonly name = 'memory_save';
  public readonly description =
    'Save or update a persistent long-term memory (user preference, workspace fact, procedural rule, pitfall, or architectural decision). Automatically deduplicates by exact title within the same scope.';
  public readonly requiresApproval = false;

  public readonly parameters: ToolParametersSchema = {
    type: 'object',
    properties: {
      id: {
        type: 'string',
        description: 'Optional memory ID to update an existing memory explicitly.',
      },
      title: {
        type: 'string',
        description: 'Short, descriptive title for the memory (max 120 chars).',
      },
      content: {
        type: 'string',
        description: 'Detailed, actionable memory content (max 2000 chars). Never store secrets.',
      },
      scope: {
        type: 'string',
        enum: ['global', 'workspace'],
        description:
          "Memory scope: 'global' for user-wide preferences/rules, 'workspace' for current repo facts/lessons (default: 'workspace').",
      },
      category: {
        type: 'string',
        enum: ['preference', 'fact', 'procedural', 'pitfall', 'decision'],
        description: "Memory category (default: 'fact').",
      },
      triggerCondition: {
        type: 'string',
        description: 'Optional condition describing when this memory applies.',
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional keywords/tags for retrieval.',
      },
      relatedFiles: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional workspace-relative file paths associated with this memory.',
      },
      pinned: {
        type: 'boolean',
        description: 'If true, always include this memory in system prompt context and protect from pruning.',
      },
      confidence: {
        type: 'number',
        description: 'Confidence score between 0 and 1 (default: 0.85).',
      },
    },
    required: ['title', 'content'],
  };

  public async execute(
    params: MemorySaveParams,
    context: ToolExecutionContext,
  ): Promise<ToolResult> {
    const memoryService = context.memoryService;
    if (!memoryService) {
      return {
        toolCallId: '',
        isError: true,
        output: 'MemoryService is not available in the current execution context.',
        summary: 'memory_save: memory service unavailable',
      };
    }

    if (!params.title || !params.title.trim()) {
      return {
        toolCallId: '',
        isError: true,
        output: 'memory_save requires a non-empty `title`.',
        summary: 'memory_save: missing title',
      };
    }

    if (!params.content || !params.content.trim()) {
      return {
        toolCallId: '',
        isError: true,
        output: 'memory_save requires non-empty `content`.',
        summary: 'memory_save: missing content',
      };
    }

    try {
      const explicitId = params.id?.trim();
      if (explicitId) {
        const existing = memoryService.getMemory(explicitId);
        if (existing?.pinned) {
          return {
            toolCallId: '',
            isError: true,
            output: `Cannot overwrite pinned memory '${existing.id}' via memory_save. Save a new memory without specifying 'id' or edit the pinned memory in Settings.`,
            summary: `Blocked overwriting pinned memory ${existing.id}`,
          };
        }
      }

      const scope = params.scope ?? 'workspace';
      const workspaceRoot =
        scope === 'workspace' ? context.mainWorkspaceRoot || context.workspaceRoot : undefined;

      const { memory, outcome } = memoryService.saveMemoryWithOutcome({
        id: explicitId || undefined,
        scope,
        workspaceRoot,
        category: params.category ?? 'fact',
        title: params.title,
        content: params.content,
        triggerCondition: params.triggerCondition,
        tags: params.tags,
        relatedFiles: params.relatedFiles,
        pinned: params.pinned,
        confidence: params.confidence,
        source: 'explicit_tool',
        sourceSessionId: context.sessionId,
      });

      return {
        toolCallId: '',
        isError: false,
        output: JSON.stringify({ action: outcome, memory }, null, 2),
        summary: `Memory ${outcome}: "${memory.title}" (${memory.id})`,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        toolCallId: '',
        isError: true,
        output: `Failed to save memory: ${msg}`,
        summary: `memory_save error: ${msg}`,
      };
    }
  }
}
