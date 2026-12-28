import * as fs from 'node:fs/promises';
import { BaseTool, type ToolExecutionContext } from './baseTool.js';
import { SyntaxLinterService } from '../diagnostics/syntaxLinterService.js';
import { defaultSecretGuard } from '../utils/secretGuard.js';
import type {
  ReplaceFileContentParams,
  ToolParametersSchema,
  ToolResult,
} from '@harni/types';

export class ReplaceFileContentTool extends BaseTool<ReplaceFileContentParams> {
  public readonly name = 'edit_file';
  public readonly description =
    'Replace a specific target block or line of text within an existing file with replacement text.';
  public readonly requiresApproval = false;

  public readonly parameters: ToolParametersSchema = {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'The path of the file to modify.',
      },
      targetContent: {
        type: 'string',
        description: 'The exact string/block to be replaced in the file.',
      },
      replacementContent: {
        type: 'string',
        description: 'The new replacement string/block.',
      },
    },
    required: ['path', 'targetContent', 'replacementContent'],
  };

  public async execute(
    params: ReplaceFileContentParams,
    context: ToolExecutionContext,
  ): Promise<ToolResult> {
    try {
      const {
        path: filePath,
        targetContent,
        replacementContent,
        allowMultiple,
        replacementChunks,
      } = params;

      const chunks =
        Array.isArray(replacementChunks) && replacementChunks.length > 0
          ? replacementChunks
          : targetContent !== undefined && replacementContent !== undefined
            ? [{ targetContent, replacementContent, allowMultiple }]
            : [];

      if (!filePath || chunks.length === 0) {
        return {
          toolCallId: '',
          isError: true,
          output: 'Missing required parameters: path, targetContent, replacementContent',
        };
      }

      const safePath = this.resolveSafePath(filePath, context.workspaceRoot);
      const secretGuard = context.secretGuard ?? defaultSecretGuard;
      const secretCheck = await secretGuard.checkPath(
        safePath,
        context.workspaceRoot,
        'write',
      );
      if (secretCheck.blocked) {
        return {
          toolCallId: '',
          isError: true,
          output:
            secretCheck.message ??
            `Access denied by SecretGuard: '${filePath}' is protected.`,
          summary: `Blocked edit_file on protected path: ${filePath}`,
        };
      }

      const MAX_EDIT_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
      const stat = await fs.stat(safePath);
      if (!stat.isFile()) {
        return {
          toolCallId: '',
          isError: true,
          output: `無法編輯非一般檔案 '${filePath}'。`,
        };
      }
      if (stat.size > MAX_EDIT_FILE_BYTES) {
        return {
          toolCallId: '',
          isError: true,
          output: `檔案過大 (${(stat.size / (1024 * 1024)).toFixed(2)} MB)，超過 edit_file 上限 5 MB。`,
        };
      }

      const rawBuf = await fs.readFile(safePath);
      const checkLen = Math.min(rawBuf.length, 1024);
      for (let i = 0; i < checkLen; i += 1) {
        if (rawBuf[i] === 0) {
          return {
            toolCallId: '',
            isError: true,
            output: `無法編輯二進位檔案 '${filePath}'。`,
          };
        }
      }

      const originalContent = rawBuf.toString('utf-8');
      let newContent = originalContent;

      for (const chunk of chunks) {
        if (chunk.targetContent === '') {
          return {
            toolCallId: '',
            isError: true,
            output: 'targetContent 不能為空字串',
          };
        }
        if (!chunk.targetContent) {
          return {
            toolCallId: '',
            isError: true,
            output: 'Missing required parameters: path, targetContent, replacementContent',
          };
        }

        const occurrences = newContent.split(chunk.targetContent).length - 1;
        if (occurrences === 0) {
          return {
            toolCallId: '',
            isError: true,
            output: `Target content not found in '${filePath}'. Make sure whitespace and line breaks match exactly.`,
          };
        }

        const canReplaceMultiple = Boolean(chunk.allowMultiple ?? allowMultiple);
        if (occurrences > 1 && !canReplaceMultiple) {
          return {
            toolCallId: '',
            isError: true,
            output: `Target content matched ${occurrences} times in '${filePath}'. Please provide more surrounding context to make the targetContent unique.`,
          };
        }

        if (canReplaceMultiple) {
          newContent = newContent.split(chunk.targetContent).join(chunk.replacementContent);
        } else {
          newContent = newContent.replace(chunk.targetContent, () => chunk.replacementContent);
        }
      }

      if (context.onFileDiff) {
        context.onFileDiff({
          path: filePath,
          originalContent,
          newContent,
          isNewFile: false,
        });
      }

      await fs.writeFile(safePath, newContent, 'utf-8');

      let output = `Successfully replaced target content in '${filePath}'.`;

      // Instant Syntax & Linter Diagnostics Feedback
      if (!context.skipInlineDiagnostics) {
        try {
          const diagResult = await SyntaxLinterService.diagnoseFile({
            filePath: safePath,
            workspaceRoot: context.workspaceRoot,
            content: newContent,
          });

          if (diagResult.diagnostics.length > 0) {
            if (context.onDiagnostics) {
              context.onDiagnostics(diagResult);
            }
            if (diagResult.formattedOutput) {
              output += `\n${diagResult.formattedOutput}`;
            }
          }
        } catch {
          // Non-blocking for replacement
        }
      }

      return {
        toolCallId: '',
        isError: false,
        output,
        summary: `Modified ${filePath}`,
      };
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      return {
        toolCallId: '',
        isError: true,
        output: `Failed to replace content in '${params.path}': ${errorMsg}`,
      };
    }
  }
}
