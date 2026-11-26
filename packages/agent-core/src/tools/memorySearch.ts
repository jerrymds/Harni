import type { MemorySearchParams, ToolParametersSchema, ToolResult } from '@harni/types';
import { BaseTool, type ToolExecutionContext } from './baseTool.js';

export class MemorySearchTool extends BaseTool<MemorySearchParams> {
  public readonly name = 'memory_search';
  public readonly description =
    'Search persistent long-term memories (user preferences, workspace facts, procedures, pitfalls, and architectural decisions) using full-text and metadata filters.';
  public readonly requiresApproval = false;

  public readonly parameters: ToolParametersSchema = {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'Search query (keywords, symbols, file paths, or Chinese/English phrases).',
      },
      scope: {
        type: 'string',
        enum: ['global', 'workspace', 'all'],
        description: "Memory scope to search: 'global', 'workspace', or 'all' (default: 'all').",
      },
      category: {
        type: 'string',
        enum: ['preference', 'fact', 'procedural', 'pitfall', 'decision'],
        description: 'Optional category filter.',
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional tag filters (case-insensitive).',
      },
      relatedFile: {
        type: 'string',
        description: 'Optional file path or filename to match against memory relatedFiles.',
      },
      pinnedOnly: {
        type: 'boolean',
        description: 'If true, only return pinned memories.',
      },
      includeEpisodes: {
        type: 'boolean',
        description:
          'If true and query is provided, also search past chat session transcripts (episodic recall).',
      },
      limit: {
        type: 'number',
        description: 'Maximum number of results to return (default: 10).',
      },
    },
    required: [],
  };

  public async execute(
    params: MemorySearchParams,
    context: ToolExecutionContext,
  ): Promise<ToolResult> {
    const memoryService = context.memoryService;
    if (!memoryService) {
      return {
        toolCallId: '',
        isError: true,
        output: 'MemoryService is not available in the current execution context.',
        summary: 'memory_search: memory service unavailable',
      };
    }

    try {
      const workspaceRoot = context.mainWorkspaceRoot || context.workspaceRoot;
      const result = await memoryService.searchMemoriesHybrid({
        query: params.query,
        scope: params.scope ?? 'all',
        workspaceRoot,
        category: params.category,
        tags: params.tags,
        relatedFile: params.relatedFile,
        pinnedOnly: params.pinnedOnly,
        limit: params.limit ?? 10,
        recordAccess: true,
      });

      if (params.includeEpisodes === true && params.query?.trim()) {
        const episodes = memoryService.searchEpisodes({
          query: params.query,
          workspaceRoot,
          excludeSessionId: context.sessionId,
          limit: 5,
        });

        return {
          toolCallId: '',
          isError: false,
          output: JSON.stringify({ ...result, episodes }, null, 2),
          summary: `Found ${result.memories.length} memory item(s) (total ${result.total}) and ${episodes.length} episode(s)`,
        };
      }

      return {
        toolCallId: '',
        isError: false,
        output: JSON.stringify(result, null, 2),
        summary: `Found ${result.memories.length} memory item(s) (total ${result.total})`,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        toolCallId: '',
        isError: true,
        output: `Failed to search memories: ${msg}`,
        summary: `memory_search error: ${msg}`,
      };
    }
  }
}
