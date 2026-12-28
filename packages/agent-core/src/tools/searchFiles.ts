import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { BaseTool, type ToolExecutionContext } from './baseTool.js';
import { defaultSecretGuard, redactSecrets } from '../utils/secretGuard.js';
import type { SearchFilesParams, ToolParametersSchema, ToolResult } from '@harni/types';

const SEARCH_IGNORES = new Set([
  '.git',
  'node_modules',
  '.turbo',
  'dist',
  'build',
  '.next',
  '.cache',
  '.pytest_cache',
  '.ruff_cache',
  '__pycache__',
  'coverage',
  '.idea',
  '.vscode',
  'tmp',
  'temp',
]);

const BINARY_EXTENSIONS = new Set([
  '.db',
  '.db-wal',
  '.db-shm',
  '.sqlite',
  '.sqlite3',
  '.bin',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.wasm',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.ico',
  '.webp',
  '.svg',
  '.bmp',
  '.tiff',
  '.mp3',
  '.mp4',
  '.avi',
  '.mov',
  '.wav',
  '.flac',
  '.zip',
  '.tar',
  '.gz',
  '.7z',
  '.rar',
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.pyc',
  '.pyd',
  '.class',
  '.o',
  '.obj',
]);

const MAX_REGEX_QUERY_LENGTH = 200;
const MAX_REGEX_LINE_LENGTH = 20_000;

function hasNestedQuantifier(pattern: string): boolean {
  const stack: Array<{ hasQuantifier: boolean }> = [];
  let inCharClass = false;
  let i = 0;

  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (inCharClass) {
      if (ch === ']') {
        inCharClass = false;
      }
      i += 1;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      i += 1;
      continue;
    }
    if (ch === '(') {
      stack.push({ hasQuantifier: false });
      i += 1;
      continue;
    }
    if (ch === ')') {
      const group = stack.pop();
      const next = pattern[i + 1];
      const isQuantified = next === '*' || next === '+' || next === '{';
      if (group && group.hasQuantifier && isQuantified) {
        return true;
      }
      if (stack.length > 0 && (group?.hasQuantifier || isQuantified)) {
        stack[stack.length - 1]!.hasQuantifier = true;
      }
      i += 1;
      continue;
    }
    if (ch === '*' || ch === '+' || ch === '{') {
      if (stack.length > 0) {
        stack[stack.length - 1]!.hasQuantifier = true;
      }
      // Reject adjacent stacked quantifiers like a++ or a**
      const prev = pattern[i - 1];
      if ((prev === '*' || prev === '+' || prev === '}') && ch !== '{') {
        return true;
      }
      if (ch === '{') {
        const closeBrace = pattern.indexOf('}', i + 1);
        if (closeBrace !== -1) {
          i = closeBrace + 1;
          continue;
        }
      }
    }
    i += 1;
  }

  return false;
}

export class SearchFilesTool extends BaseTool<SearchFilesParams> {
  public readonly name = 'search_files';
  public readonly description =
    'Search for regex or literal text across files in the workspace. Returns matching file paths and lines.';
  public readonly requiresApproval = false;

  public readonly parameters: ToolParametersSchema = {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'The search term or regex pattern.',
      },
      path: {
        type: 'string',
        description: 'Directory path to scope search within (defaults to ".").',
      },
      isRegex: {
        type: 'boolean',
        description: 'Whether query should be evaluated as regular expression (defaults to false).',
      },
    },
    required: ['query'],
  };

  public async execute(
    params: SearchFilesParams,
    context: ToolExecutionContext,
  ): Promise<ToolResult> {
    try {
      if (!params.query) {
        return {
          toolCallId: '',
          isError: true,
          output: 'Missing required parameter: query',
        };
      }

      if (params.isRegex) {
        if (params.query.length > MAX_REGEX_QUERY_LENGTH) {
          return {
            toolCallId: '',
            isError: true,
            output: `Regex query exceeds maximum allowed length (${MAX_REGEX_QUERY_LENGTH} characters).`,
          };
        }
        if (hasNestedQuantifier(params.query)) {
          return {
            toolCallId: '',
            isError: true,
            output: 'Unsafe regex pattern rejected: nested or stacked quantifiers are not allowed (ReDoS protection).',
          };
        }
      }

      const targetRelPath = params.path || '.';
      const safeDir = this.resolveSafePath(targetRelPath, context.workspaceRoot);
      const resolvedWorkspaceRoot = path.resolve(context.workspaceRoot);
      const realWorkspaceRoot = await fs.realpath(resolvedWorkspaceRoot).catch(() => resolvedWorkspaceRoot);
      const realSafeDir = await fs.realpath(safeDir).catch(() => safeDir);
      const pattern = params.isRegex
        ? new RegExp(params.query, 'i')
        : params.query.toLowerCase();

      const secretGuard = context.secretGuard ?? defaultSecretGuard;
      await secretGuard.loadWorkspaceRules(context.workspaceRoot);

      const startWorkspaceRel = path
        .relative(resolvedWorkspaceRoot, safeDir)
        .replace(/\\/g, '/');
      const realStartRel = path
        .relative(realWorkspaceRoot, realSafeDir)
        .replace(/\\/g, '/');
      const isStartBlocked =
        (startWorkspaceRel &&
          !startWorkspaceRel.startsWith('..') &&
          secretGuard.checkPathSync(
            startWorkspaceRel,
            'discover',
            true,
            context.workspaceRoot,
          ).blocked) ||
        (realStartRel &&
          !realStartRel.startsWith('..') &&
          realStartRel !== startWorkspaceRel &&
          secretGuard.checkPathSync(
            realStartRel,
            'discover',
            true,
            context.workspaceRoot,
          ).blocked);
      if (isStartBlocked) {
        return {
          toolCallId: '',
          isError: false,
          output: `No matches found for "${params.query}"`,
          summary: `Found 0 matches for "${params.query}"`,
        };
      }

      const results: string[] = [];
      let totalMatches = 0;
      let totalChars = 0;
      const MAX_MATCHES = 100;
      const MAX_OUTPUT_CHARS = 40_000;
      const MAX_FILE_SIZE = 1.5 * 1024 * 1024; // 1.5 MB max file size for text searching
      const MAX_LINE_LENGTH = 300;
      let isTruncated = false;

      const isBinaryBuffer = (buf: Buffer): boolean => {
        const checkLen = Math.min(buf.length, 1024);
        for (let i = 0; i < checkLen; i++) {
          if (buf[i] === 0) return true;
        }
        return false;
      };

      const searchFile = async (filePath: string, relativePath: string, fileName: string) => {
        try {
          const ext = path.extname(fileName).toLowerCase();
          if (BINARY_EXTENSIONS.has(ext)) return;

          const stat = await fs.lstat(filePath);
          if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_FILE_SIZE) return;

          const buf = await fs.readFile(filePath);
          if (isBinaryBuffer(buf)) return;

          const content = buf.toString('utf-8');
          const lines = content.split('\n');
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i]!;
            if (params.isRegex && line.length > MAX_REGEX_LINE_LENGTH) {
              continue;
            }
            const isMatch = params.isRegex
              ? (pattern as RegExp).test(line)
              : line.toLowerCase().includes(pattern as string);

            if (isMatch) {
              let trimmedLine = line.trim();
              let safeTrimmedLine: string;
              // Truncate overly long single lines (e.g., minified JSON or bundle JS)
              // Redact a wider window around the match first so secrets spanning the boundary are masked.
              if (trimmedLine.length > MAX_LINE_LENGTH) {
                const matchIdx = params.isRegex
                  ? trimmedLine.search(pattern as RegExp)
                  : trimmedLine.toLowerCase().indexOf(pattern as string);
                if (matchIdx !== -1) {
                  const winStart = Math.max(0, matchIdx - 180);
                  const winEnd = Math.min(trimmedLine.length, matchIdx + 230);
                  const redactedWindow = redactSecrets(trimmedLine.substring(winStart, winEnd)).text;
                  const relStart = Math.max(0, Math.min(redactedWindow.length, matchIdx - winStart - 100));
                  const relEnd = Math.min(redactedWindow.length, relStart + 250);
                  const prefix = winStart + relStart > 0 ? '... ' : '';
                  const suffix = winStart + relEnd < trimmedLine.length ? ' ...' : '';
                  safeTrimmedLine = prefix + redactedWindow.substring(relStart, relEnd).trim() + suffix;
                } else {
                  safeTrimmedLine = redactSecrets(trimmedLine.slice(0, MAX_LINE_LENGTH + 100)).text.slice(0, MAX_LINE_LENGTH) + ' ...';
                }
              } else {
                safeTrimmedLine = redactSecrets(trimmedLine).text;
              }

              const matchStr = `${relativePath}:${i + 1}: ${safeTrimmedLine}`;
              if (totalChars + matchStr.length > MAX_OUTPUT_CHARS) {
                isTruncated = true;
                return;
              }

              results.push(matchStr);
              totalChars += matchStr.length + 1;
              totalMatches++;
              if (totalMatches >= MAX_MATCHES) return;
            }
          }
        } catch {
          // ignore unreadable/permission-denied files
        }
      };

      const walk = async (currentDir: string, relativePrefix: string, depth = 0) => {
        if (depth > 10 || totalMatches >= MAX_MATCHES || isTruncated) return;
        const dirents = await fs.readdir(currentDir, { withFileTypes: true });

        for (const dirent of dirents) {
          if (SEARCH_IGNORES.has(dirent.name) || dirent.isSymbolicLink()) continue;

          const isDir = dirent.isDirectory();
          const isFile = dirent.isFile();
          if (!isDir && !isFile) continue;

          const relPath = path.join(relativePrefix, dirent.name).replace(/\\/g, '/');
          const fullPath = path.join(currentDir, dirent.name);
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
            await walk(fullPath, relPath, depth + 1);
          } else {
            await searchFile(fullPath, relPath, dirent.name);
          }
          if (totalMatches >= MAX_MATCHES || isTruncated) return;
        }
      };

      await walk(safeDir, '');

      let output = results.join('\n');
      if (isTruncated) {
        output += `\n...[搜尋結果已達輸出上限 (${MAX_OUTPUT_CHARS.toLocaleString()} 字元)，已截斷以維護 Token 安全]...`;
      } else if (results.length === 0) {
        output = `No matches found for "${params.query}"`;
      }

      return {
        toolCallId: '',
        isError: false,
        output,
        summary: `Found ${totalMatches} matches for "${params.query}"${isTruncated ? ' (truncated)' : ''}`,
      };
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      return {
        toolCallId: '',
        isError: true,
        output: `Failed to search files: ${errorMsg}`,
      };
    }
  }
}

