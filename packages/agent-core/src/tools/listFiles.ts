import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { BaseTool, type ToolExecutionContext } from './baseTool.js';
import { defaultSecretGuard } from '../utils/secretGuard.js';
import {
  globMatchLinear,
  type ListFilesParams,
  type ToolParametersSchema,
  type ToolResult,
} from '@harni/types';

const DEFAULT_IGNORES = new Set([
  '.git',
  'node_modules',
  '.turbo',
  'dist',
  'build',
  '.next',
  '.cache',
]);

export class ListFilesTool extends BaseTool<ListFilesParams> {
  public readonly name = 'list_files';
  public readonly description =
    'List files and subdirectories in a given directory path within the workspace.';
  public readonly requiresApproval = false;

  public readonly parameters: ToolParametersSchema = {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Directory path relative to workspace root (defaults to ".").',
      },
      recursive: {
        type: 'boolean',
        description: 'Whether to list subdirectories recursively (defaults to true).',
      },
    },
  };

  public async execute(
    params: ListFilesParams,
    context: ToolExecutionContext,
  ): Promise<ToolResult> {
    try {
      const targetRelPath = params.path || '.';
      const safeDir = this.resolveSafePath(targetRelPath, context.workspaceRoot);
      const resolvedWorkspaceRoot = path.resolve(context.workspaceRoot);
      const secretGuard = context.secretGuard ?? defaultSecretGuard;
      await secretGuard.loadWorkspaceRules(context.workspaceRoot);

      const startWorkspaceRel = path
        .relative(resolvedWorkspaceRoot, safeDir)
        .replace(/\\/g, '/');
      if (
        startWorkspaceRel &&
        !startWorkspaceRel.startsWith('..') &&
        secretGuard.checkPathSync(
          startWorkspaceRel,
          'discover',
          true,
          context.workspaceRoot,
        ).blocked
      ) {
        return {
          toolCallId: '',
          isError: false,
          output: '(empty directory)',
          summary: `Found 0 items in ${targetRelPath}`,
        };
      }

      const isRecursive = params.recursive ?? true;
      const rawPattern = params.pattern?.trim();
      const hasWildcard = Boolean(
        rawPattern && (rawPattern.includes('*') || rawPattern.includes('?')),
      );
      const lowerPattern = rawPattern?.toLowerCase();

      const MAX_LIST_ENTRIES = 2000;
      const entries: string[] = [];
      let truncated = false;

      const matchesFilter = (relPath: string, name: string): boolean => {
        if (!rawPattern) return true;
        if (hasWildcard) {
          return globMatchLinear(rawPattern, name) || globMatchLinear(rawPattern, relPath);
        }
        return (
          name.toLowerCase().includes(lowerPattern!) ||
          relPath.toLowerCase().includes(lowerPattern!)
        );
      };

      const walk = async (currentDir: string, relativePrefix: string, depth = 0) => {
        if (depth > 10 || truncated) return; // guard against deep recursion and entry limit
        const dirents = await fs.readdir(currentDir, { withFileTypes: true });

        for (const dirent of dirents) {
          if (entries.length >= MAX_LIST_ENTRIES) {
            truncated = true;
            return;
          }
          if (DEFAULT_IGNORES.has(dirent.name) || dirent.isSymbolicLink()) continue;

          const isDir = dirent.isDirectory();
          const isFile = dirent.isFile();
          if (!isDir && !isFile) continue;

          const fullPath = path.join(currentDir, dirent.name);
          const relPath = path.join(relativePrefix, dirent.name).replace(/\\/g, '/');
          const workspaceRelPath = path
            .relative(resolvedWorkspaceRoot, fullPath)
            .replace(/\\/g, '/');

          if (
            secretGuard.checkPathSync(
              workspaceRelPath,
              'discover',
              isDir,
              context.workspaceRoot,
            ).blocked
          ) {
            continue;
          }

          if (isDir) {
            if (matchesFilter(relPath, dirent.name)) {
              entries.push(`${relPath}/`);
            }
            if (isRecursive && !truncated) {
              await walk(fullPath, relPath, depth + 1);
            }
          } else if (matchesFilter(relPath, dirent.name)) {
            entries.push(relPath);
          }
        }
      };

      await walk(safeDir, '');

      const suffix = truncated ? `\n...[truncated at ${MAX_LIST_ENTRIES} entries]` : '';
      return {
        toolCallId: '',
        isError: false,
        output: entries.length > 0 ? `${entries.join('\n')}${suffix}` : '(empty directory)',
        summary: `Found ${entries.length} items in ${targetRelPath}${truncated ? ' (truncated)' : ''}`,
      };
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      return {
        toolCallId: '',
        isError: true,
        output: `Failed to list files in '${params.path || '.'}': ${errorMsg}`,
      };
    }
  }
}
