import * as path from 'node:path';
import type { FileScopePolicy, ScopeViolationAuditResult } from '@harni/types';
import type { GitCheckpointService } from '../git/gitCheckpointService.js';
import { isRelativeOutside } from './pathSecurity.js';

export interface FileScopeCheckResult {
  allowed: boolean;
  reason?: 'readonly-path' | 'outside-writable-paths';
  matchedPattern?: string;
  normalizedPath: string;
  message?: string;
}

const FILE_SCOPE_WRITE_TOOLS = new Set([
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
]);

export function isFileScopeCheckedTool(canonicalToolName: string): boolean {
  return FILE_SCOPE_WRITE_TOOLS.has(canonicalToolName.trim().toLowerCase());
}

function normalizePosixSlashes(rawPath: string): string {
  let normalized = rawPath.trim().replace(/\\/g, '/');
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  while (normalized.startsWith('/')) {
    normalized = normalized.slice(1);
  }
  return normalized;
}

function normalizePatternList(patterns?: string[]): string[] | undefined {
  if (patterns === undefined) {
    return undefined;
  }
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of patterns) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      cleaned.push(trimmed);
    }
  }
  return cleaned;
}

export function normalizeFileScopePolicy(
  policy?: FileScopePolicy,
): FileScopePolicy | undefined {
  if (!policy) {
    return undefined;
  }
  const writablePaths = normalizePatternList(policy.writablePaths);
  const readonlyPaths = normalizePatternList(policy.readonlyPaths);
  if (writablePaths === undefined && readonlyPaths === undefined) {
    return undefined;
  }
  return {
    ...(writablePaths !== undefined ? { writablePaths } : {}),
    ...(readonlyPaths !== undefined ? { readonlyPaths } : {}),
  };
}

/**
 * Merges an override FileScopePolicy (e.g. from spawn params) over a base policy
 * (e.g. from SubagentDefinition). Explicitly specified arrays in override take precedence;
 * omitted fields fall back to basePolicy.
 */
export function mergeFileScopePolicies(
  overridePolicy?: FileScopePolicy,
  basePolicy?: FileScopePolicy,
): FileScopePolicy | undefined {
  const writablePaths =
    overridePolicy?.writablePaths !== undefined
      ? normalizePatternList(overridePolicy.writablePaths)
      : normalizePatternList(basePolicy?.writablePaths);

  const readonlyPaths =
    overridePolicy?.readonlyPaths !== undefined
      ? normalizePatternList(overridePolicy.readonlyPaths)
      : normalizePatternList(basePolicy?.readonlyPaths);

  if (writablePaths === undefined && readonlyPaths === undefined) {
    return undefined;
  }
  return {
    ...(writablePaths !== undefined ? { writablePaths } : {}),
    ...(readonlyPaths !== undefined ? { readonlyPaths } : {}),
  };
}

export function hasActiveFileScope(policy?: FileScopePolicy): boolean {
  if (!policy) return false;
  const writable = normalizePatternList(policy.writablePaths);
  const readonly = normalizePatternList(policy.readonlyPaths);
  return Boolean(
    (writable && writable.length > 0) || (readonly && readonly.length > 0),
  );
}

function escapeRegexChar(ch: string): string {
  return ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

function buildGlobRegexBody(pattern: string): string {
  let regexStr = '';
  let i = 0;

  while (i < pattern.length) {
    if (pattern.slice(i, i + 4) === '/**/') {
      regexStr += '/(?:.+/)?';
      i += 4;
      continue;
    }
    if (pattern.slice(i, i + 3) === '**/') {
      regexStr += '(?:.+/)?';
      i += 3;
      continue;
    }
    if (pattern.slice(i, i + 2) === '**') {
      regexStr += '.*';
      i += 2;
      continue;
    }
    const ch = pattern[i]!;
    if (ch === '*') {
      regexStr += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      regexStr += '[^/]';
      i += 1;
      continue;
    }
    regexStr += escapeRegexChar(ch);
    i += 1;
  }

  return regexStr;
}

function compileScopePattern(
  rawPattern: string,
  caseSensitive = process.platform !== 'win32',
): RegExp {
  let normalized = normalizePosixSlashes(rawPattern);
  const hadTrailingSlash = normalized.endsWith('/');
  while (normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }

  if (!normalized || normalized === '.') {
    return new RegExp('^.*$', caseSensitive ? '' : 'i');
  }

  const hasGlobChars = normalized.includes('*') || normalized.includes('?');
  const body = buildGlobRegexBody(normalized);
  const regexStr =
    !hasGlobChars || hadTrailingSlash ? `^(?:${body})(?:/.*)?$` : `^${body}$`;

  return new RegExp(regexStr, caseSensitive ? '' : 'i');
}

export function normalizeScopeTargetPath(
  targetPath: string,
  workspaceRoot?: string,
): { normalizedPath: string; isOutsideWorkspace: boolean } {
  const trimmed = targetPath.trim();
  if (!trimmed) {
    return { normalizedPath: '', isOutsideWorkspace: false };
  }

  if (workspaceRoot && workspaceRoot.trim()) {
    const slashNormalized = trimmed.replace(/\\/g, '/');
    const resolvedRoot = path.resolve(workspaceRoot);
    const resolvedTarget = path.isAbsolute(slashNormalized)
      ? path.resolve(slashNormalized)
      : path.resolve(resolvedRoot, slashNormalized);
    const rel = path.relative(resolvedRoot, resolvedTarget);
    if (isRelativeOutside(rel)) {
      return {
        normalizedPath: rel.replace(/\\/g, '/'),
        isOutsideWorkspace: true,
      };
    }
    let posix = rel.replace(/\\/g, '/');
    while (posix.startsWith('./')) {
      posix = posix.slice(2);
    }
    return {
      normalizedPath: posix === '.' ? '' : posix,
      isOutsideWorkspace: false,
    };
  }

  let posix = normalizePosixSlashes(trimmed);
  while (posix.endsWith('/')) {
    posix = posix.slice(0, -1);
  }
  return {
    normalizedPath: posix === '.' ? '' : posix,
    isOutsideWorkspace: false,
  };
}

function matchPattern(normalizedPath: string, rawPattern: string): boolean {
  const regex = compileScopePattern(rawPattern);
  return regex.test(normalizedPath);
}

export function isPathWritable(
  targetPath: string,
  workspaceRoot: string,
  policy?: FileScopePolicy,
): FileScopeCheckResult {
  const { normalizedPath, isOutsideWorkspace } = normalizeScopeTargetPath(
    targetPath,
    workspaceRoot,
  );

  if (!hasActiveFileScope(policy)) {
    return {
      allowed: true,
      normalizedPath,
    };
  }

  const writableList = normalizePatternList(policy?.writablePaths) ?? [];
  const readonlyList = normalizePatternList(policy?.readonlyPaths) ?? [];

  if (isOutsideWorkspace) {
    return {
      allowed: false,
      reason: 'outside-writable-paths',
      normalizedPath,
      message:
        writableList.length > 0
          ? `File '${normalizedPath}' is outside workspace root and not in allowed writablePaths: [${writableList.join(', ')}].`
          : `File '${normalizedPath}' is outside workspace root and cannot be modified under active file scope restrictions.`,
    };
  }

  // 1. readonlyPaths always takes precedence over writablePaths
  for (const pattern of readonlyList) {
    if (matchPattern(normalizedPath, pattern)) {
      const writableHint =
        writableList.length > 0
          ? ` Allowed writablePaths: [${writableList.join(', ')}].`
          : '';
      return {
        allowed: false,
        reason: 'readonly-path',
        matchedPattern: pattern,
        normalizedPath,
        message: `File '${normalizedPath}' is protected by readonlyPaths pattern '${pattern}' (readonlyPaths: [${readonlyList.join(', ')}]).${writableHint}`,
      };
    }
  }

  // 2. If writablePaths is non-empty, target must match at least one whitelist entry
  if (writableList.length > 0) {
    for (const pattern of writableList) {
      if (matchPattern(normalizedPath, pattern)) {
        return {
          allowed: true,
          matchedPattern: pattern,
          normalizedPath,
        };
      }
    }

    const readonlyHint =
      readonlyList.length > 0
        ? ` Forbidden readonlyPaths: [${readonlyList.join(', ')}].`
        : '';
    return {
      allowed: false,
      reason: 'outside-writable-paths',
      normalizedPath,
      message: `File '${normalizedPath}' is outside allowed writablePaths: [${writableList.join(', ')}].${readonlyHint}`,
    };
  }

  return {
    allowed: true,
    normalizedPath,
  };
}

export function formatFileScopePromptSection(policy: FileScopePolicy): string {
  const writableList = normalizePatternList(policy.writablePaths) ?? [];
  const readonlyList = normalizePatternList(policy.readonlyPaths) ?? [];

  const lines: string[] = [
    '==== FILE SCOPE RESTRICTIONS ====',
    'Strict file modification boundaries are enforced for this task. Out-of-scope edits are blocked by file tools and any out-of-scope workspace modifications (including via `run_command`) will be automatically reverted on completion.',
  ];

  if (writableList.length > 0) {
    lines.push(`- **Allowed Writable Paths (whitelist)**: ${writableList.map((p) => `\`${p}\``).join(', ')}`);
  } else {
    lines.push('- **Allowed Writable Paths**: All workspace files except the forbidden readonly paths listed below.');
  }

  if (readonlyList.length > 0) {
    lines.push(`- **Forbidden Readonly Paths (takes precedence over writable paths)**: ${readonlyList.map((p) => `\`${p}\``).join(', ')}`);
  }

  lines.push('- Do NOT create, modify, rename, or delete any file outside these boundaries.');

  return lines.join('\n');
}

export function formatScopeViolationWarning(
  audit?: ScopeViolationAuditResult,
): string | undefined {
  if (!audit || !audit.checked) {
    return undefined;
  }
  if (audit.revertedFiles.length === 0 && audit.failedReverts.length === 0) {
    return undefined;
  }

  const lines: string[] = [
    '⚠️ **File Scope Guard Audit**: Detected out-of-scope file modifications outside the allowed `writablePaths` / `readonlyPaths` policy:',
  ];
  if (audit.revertedFiles.length > 0) {
    lines.push(
      `- **Automatically Reverted (${audit.revertedFiles.length})**: ${audit.revertedFiles.map((f) => `\`${f}\``).join(', ')}`,
    );
  }
  if (audit.failedReverts.length > 0) {
    lines.push(
      `- **Failed to Revert (${audit.failedReverts.length})**: ${audit.failedReverts.map((f) => `\`${f.path}\` (${f.reason})`).join(', ')}`,
    );
  }
  return lines.join('\n');
}

export async function captureBaselineChangedFiles(
  workspaceRoot: string,
  gitCheckpointService: GitCheckpointService,
): Promise<Set<string>> {
  const changes = await gitCheckpointService.getWorkingTreeChanges(workspaceRoot);
  if (!changes.isGitRepo) {
    return new Set<string>();
  }
  const baseline = new Set<string>();
  for (const file of changes.files) {
    const { normalizedPath } = normalizeScopeTargetPath(file.path, workspaceRoot);
    if (normalizedPath) {
      baseline.add(normalizedPath);
    }
  }
  return baseline;
}

export async function auditAndRevertOutOfScopeChanges(params: {
  workspaceRoot: string;
  policy?: FileScopePolicy;
  gitCheckpointService: GitCheckpointService;
  baselineChangedFiles?: Set<string>;
}): Promise<ScopeViolationAuditResult> {
  const { workspaceRoot, policy, gitCheckpointService, baselineChangedFiles } = params;

  if (!hasActiveFileScope(policy)) {
    return {
      checked: false,
      violatingFiles: [],
      revertedFiles: [],
      failedReverts: [],
    };
  }

  const changes = await gitCheckpointService.getWorkingTreeChanges(workspaceRoot);
  if (!changes.isGitRepo) {
    return {
      checked: false,
      violatingFiles: [],
      revertedFiles: [],
      failedReverts: [],
    };
  }

  const violatingFiles: string[] = [];
  const revertedFiles: string[] = [];
  const failedReverts: Array<{ path: string; reason: string }> = [];

  for (const file of changes.files) {
    const check = isPathWritable(file.path, workspaceRoot, policy);
    if (baselineChangedFiles?.has(check.normalizedPath)) {
      continue;
    }

    if (!check.allowed) {
      violatingFiles.push(file.path);
      try {
        const revertRes = await gitCheckpointService.revertSingleFile(
          workspaceRoot,
          file.path,
        );
        if (revertRes.success) {
          revertedFiles.push(file.path);
        } else {
          failedReverts.push({
            path: file.path,
            reason: revertRes.message || 'Unknown revert error',
          });
        }
      } catch (err: unknown) {
        failedReverts.push({
          path: file.path,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  return {
    checked: true,
    violatingFiles,
    revertedFiles,
    failedReverts,
  };
}
