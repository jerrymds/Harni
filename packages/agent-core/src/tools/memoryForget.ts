import type { MemoryForgetParams, ToolParametersSchema, ToolResult } from '@harni/types';
import { BaseTool, type ToolExecutionContext } from './baseTool.js';

export class MemoryForgetTool extends BaseTool<MemoryForgetParams> {
  public readonly name = 'memory_forget';
  public readonly description =
    'Delete an obsolete or incorrect memory by explicit `id`. If `id` is omitted and `query` is provided, lists the top 5 matching candidates without deleting so you can confirm the exact `id`.';
  public readonly requiresApproval = false;

  public readonly parameters: ToolParametersSchema = {
    type: 'object',
    properties: {
      id: {
        type: 'string',
        description: 'Explicit memory ID to delete.',
      },
      query: {
        type: 'string',
        description:
          'Search query to list up to 5 candidate memories when `id` is unknown (does not delete).',
      },
    },
    required: [],
  };

  public async execute(
    params: MemoryForgetParams,
    context: ToolExecutionContext,
  ): Promise<ToolResult> {
    const memoryService = context.memoryService;
    if (!memoryService) {
      return {
        toolCallId: '',
        isError: true,
        output: 'MemoryService is not available in the current execution context.',
        summary: 'memory_forget: memory service unavailable',
      };
    }

    try {
      const id = params.id?.trim();
      if (id) {
        const existing = memoryService.getMemory(id);
        if (!existing) {
          return {
            toolCallId: '',
            isError: true,
            output: `No memory found with ID '${id}'.`,
            summary: `Memory not found: ${id}`,
          };
        }
        if (existing.pinned) {
          return {
            toolCallId: '',
            isError: true,
            output: `Cannot delete pinned memory '${id}' via memory_forget. Pinned memories are protected and must be unpinned or deleted manually in Settings.`,
            summary: `Blocked deleting pinned memory ${id}`,
          };
        }

        const deleted = memoryService.deleteMemory(id);
        if (!deleted) {
          return {
            toolCallId: '',
            isError: true,
            output: `No memory found with ID '${id}'.`,
            summary: `Memory not found: ${id}`,
          };
        }
        return {
          toolCallId: '',
          isError: false,
          output: JSON.stringify({ deleted: true, id }, null, 2),
          summary: `Deleted memory ${id}`,
        };
      }

      const query = params.query?.trim();
      if (query) {
        const workspaceRoot = context.mainWorkspaceRoot || context.workspaceRoot;
        const res = memoryService.searchMemories({
          query,
          scope: 'all',
          workspaceRoot,
          limit: 5,
          recordAccess: false,
        });

        return {
          toolCallId: '',
          isError: false,
          output: JSON.stringify(
            {
              deleted: false,
              message:
                'No memory was deleted. Call memory_forget with an explicit `id` from the candidates below to delete.',
              candidates: res.memories.map((m) => ({
                id: m.id,
                title: m.title,
                scope: m.scope,
                category: m.category,
                pinned: m.pinned,
                snippet: m.content.slice(0, 140),
              })),
            },
            null,
            2,
          ),
          summary: `Listed ${res.memories.length} candidate(s); explicit id required to delete`,
        };
      }

      return {
        toolCallId: '',
        isError: true,
        output:
          'memory_forget requires either an explicit `id` to delete or a `query` to list candidates.',
        summary: 'memory_forget: missing id or query',
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        toolCallId: '',
        isError: true,
        output: `Failed to forget memory: ${msg}`,
        summary: `memory_forget error: ${msg}`,
      };
    }
  }
}
