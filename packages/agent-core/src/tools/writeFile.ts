import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { BaseTool, type ToolExecutionContext } from './baseTool.js';
import { SyntaxLinterService } from '../diagnostics/syntaxLinterService.js';
import { defaultSecretGuard } from '../utils/secretGuard.js';
import type { ToolParametersSchema, ToolResult, WriteFileParams } from '@harni/types';

export class WriteFileTool extends BaseTool<WriteFileParams> {
  public readonly name = 'write_file';
  public readonly description =
    'Create a new file or overwrite an existing file with the provided content.';
  public readonly requiresApproval = false;

  public readonly parameters: ToolParametersSchema = {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'The path of the file to write to.',
      },
      content: {
        type: 'string',
        description: 'The full content to write to the file.',
      },
    },
    required: ['path', 'content'],
  };

  public async execute(
    params: WriteFileParams,
    context: ToolExecutionContext,
  ): Promise<ToolResult> {
    try {
      if (!params.path || params.content === undefined) {
        return {
          toolCallId: '',
          isError: true,
          output: 'Missing required parameters: path and content',
        };
      }

      const safePath = this.resolveSafePath(params.path, context.workspaceRoot);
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
            `Access denied by SecretGuard: '${params.path}' is protected.`,
          summary: `Blocked write_file on protected path: ${params.path}`,
        };
      }

      const MAX_WRITE_CONTENT_BYTES = 10 * 1024 * 1024; // 10 MB
      const MAX_DIFF_BYTES = 5 * 1024 * 1024; // 5 MB
      const newContentBytes = Buffer.byteLength(params.content, 'utf8');
      if (newContentBytes > MAX_WRITE_CONTENT_BYTES) {
        return {
          toolCallId: '',
          isError: true,
          output: `寫入內容過大 (${(newContentBytes / (1024 * 1024)).toFixed(2)} MB)，超過上限 10 MB。`,
        };
      }

      const parentDir = path.dirname(safePath);
      await fs.mkdir(parentDir, { recursive: true });

      let originalContent = '';
      let isNewFile = true;
      let canEmitDiff = newContentBytes <= MAX_DIFF_BYTES;

      try {
        const stat = await fs.stat(safePath);
        if (!stat.isFile()) {
          return {
            toolCallId: '',
            isError: true,
            output: `無法覆寫非一般檔案 '${params.path}'。`,
          };
        }
        isNewFile = false;
        if (stat.size > MAX_DIFF_BYTES) {
          canEmitDiff = false;
        } else if (canEmitDiff) {
          const buf = await fs.readFile(safePath);
          const checkLen = Math.min(buf.length, 1024);
          let isBinary = false;
          for (let i = 0; i < checkLen; i += 1) {
            if (buf[i] === 0) {
              isBinary = true;
              break;
            }
          }
          if (isBinary) {
            canEmitDiff = false;
          } else {
            originalContent = buf.toString('utf-8');
          }
        }
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          isNewFile = true;
        } else {
          throw err;
        }
      }

      // Notify Diff listeners for Monaco Diff Viewer in Web UI
      if (context.onFileDiff && canEmitDiff) {
        context.onFileDiff({
          path: params.path,
          originalContent,
          newContent: params.content,
          isNewFile,
        });
      }

      await fs.writeFile(safePath, params.content, 'utf-8');

      let output = `Successfully wrote ${params.content.length} characters to ${params.path} (${isNewFile ? 'new file' : 'updated'})`;

      // Instant Syntax & Linter Diagnostics Feedback
      if (!context.skipInlineDiagnostics) {
        try {
          const diagResult = await SyntaxLinterService.diagnoseFile({
            filePath: safePath,
            workspaceRoot: context.workspaceRoot,
            content: params.content,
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
          // Non-blocking for file writing
        }
      }

      return {
        toolCallId: '',
        isError: false,
        output,
        summary: `Wrote ${params.path}`,
      };
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      return {
        toolCallId: '',
        isError: true,
        output: `Failed to write file '${params.path}': ${errorMsg}`,
      };
    }
  }
}
