import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  DEFAULT_HOOK_TIMEOUT_MS,
  parseHooksArrayOrEventMap,
  type HookRuleSource,
  type NormalizedUserHookRule,
  type WorkspaceHooksSummary,
} from '@harni/types';
import { resolveSafePath } from '../utils/pathSecurity.js';

export const WORKSPACE_HOOK_RELATIVE_PATHS = [
  '.harni/hooks.json',
  '.harni/hooks.local.json',
] as const;

interface HookFileCacheEntry {
  mtimeMs: number;
  defaultTimeoutMs: number;
  source: HookRuleSource;
  rules: NormalizedUserHookRule[];
  error?: string;
}

export const MAX_HOOK_FILE_CACHE_ENTRIES = 64;

const fileCache = new Map<string, HookFileCacheEntry>();

function setFileCacheEntry(key: string, entry: HookFileCacheEntry): void {
  if (fileCache.has(key)) {
    fileCache.delete(key);
  } else if (fileCache.size >= MAX_HOOK_FILE_CACHE_ENTRIES) {
    const oldestKey = fileCache.keys().next().value;
    if (oldestKey !== undefined) {
      fileCache.delete(oldestKey);
    }
  }
  fileCache.set(key, entry);
}

export function getHookConfigLoaderCacheSize(): number {
  return fileCache.size;
}

export function clearHookConfigLoaderCache(): void {
  fileCache.clear();
}

export interface LoadHooksFileResult {
  rules: NormalizedUserHookRule[];
  error?: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parses a JSON hooks file supporting:
 * - `{ hooks: UserHookRule[] }`
 * - `{ hooks: { PreToolUse: [{ matcher, hooks: [{ type: 'command', command, timeout }] }] } }`
 * - Top-level `UserHookRule[]`
 * - Top-level event map `{ PreToolUse: [...] }`
 */
export function loadHooksFileFromPath(
  filePath: string,
  source: HookRuleSource,
  defaultTimeoutMs = DEFAULT_HOOK_TIMEOUT_MS,
): LoadHooksFileResult {
  const resolvedPath = path.resolve(filePath);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolvedPath);
  } catch (err: unknown) {
    fileCache.delete(resolvedPath);
    const msg = err instanceof Error ? err.message : String(err);
    return { rules: [], error: `Failed to stat hooks file '${resolvedPath}': ${msg}` };
  }

  if (!stat.isFile()) {
    return { rules: [], error: `Hooks path is not a regular file: '${resolvedPath}'` };
  }

  const cached = fileCache.get(resolvedPath);
  if (
    cached &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.defaultTimeoutMs === defaultTimeoutMs &&
    cached.source === source
  ) {
    setFileCacheEntry(resolvedPath, cached);
    return {
      rules: cached.rules.map((r) => ({ ...r, ...(r.env ? { env: { ...r.env } } : {}) })),
      ...(cached.error ? { error: cached.error } : {}),
    };
  }

  try {
    const rawText = fs.readFileSync(resolvedPath, 'utf8');
    const parsed: unknown = JSON.parse(rawText);
    let rawHooksTarget: unknown = parsed;
    if (isPlainRecord(parsed) && 'hooks' in parsed) {
      rawHooksTarget = parsed.hooks;
    }

    const rules = parseHooksArrayOrEventMap(rawHooksTarget, {
      defaultTimeoutMs,
      source,
    });
    const entry: HookFileCacheEntry = {
      mtimeMs: stat.mtimeMs,
      defaultTimeoutMs,
      source,
      rules,
    };
    setFileCacheEntry(resolvedPath, entry);
    return {
      rules: rules.map((r) => ({ ...r, ...(r.env ? { env: { ...r.env } } : {}) })),
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    const error = `Failed to parse hooks file '${resolvedPath}': ${msg}`;
    setFileCacheEntry(resolvedPath, {
      mtimeMs: stat.mtimeMs,
      defaultTimeoutMs,
      source,
      rules: [],
      error,
    });
    return { rules: [], error };
  }
}

export function loadWorkspaceHooks(
  workspaceRoot: string,
  defaultTimeoutMs = DEFAULT_HOOK_TIMEOUT_MS,
): WorkspaceHooksSummary {
  const detectedFiles: string[] = [];
  const rules: NormalizedUserHookRule[] = [];
  const errors: string[] = [];
  const seenIds = new Set<string>();

  for (const relPath of WORKSPACE_HOOK_RELATIVE_PATHS) {
    let safePath: string;
    try {
      safePath = resolveSafePath(relPath, workspaceRoot);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Skipped unsafe hooks path '${relPath}': ${msg}`);
      continue;
    }

    let stat: fs.Stats;
    try {
      if (!fs.existsSync(safePath)) {
        continue;
      }
      stat = fs.statSync(safePath);
      if (!stat.isFile()) {
        continue;
      }
    } catch {
      continue;
    }

    detectedFiles.push(relPath);
    const loaded = loadHooksFileFromPath(safePath, 'workspace', defaultTimeoutMs);
    if (loaded.error) {
      errors.push(loaded.error);
      continue;
    }

    for (const rule of loaded.rules) {
      let uniqueId = rule.id;
      let suffix = 2;
      while (seenIds.has(uniqueId)) {
        uniqueId = `${rule.id}_${suffix}`;
        suffix += 1;
      }
      seenIds.add(uniqueId);
      rules.push(uniqueId === rule.id ? rule : { ...rule, id: uniqueId });
    }
  }

  return {
    detectedFiles,
    loadedCount: rules.length,
    rules,
    errors,
  };
}

export function inspectWorkspaceHooks(
  workspaceRoot: string,
  defaultTimeoutMs = DEFAULT_HOOK_TIMEOUT_MS,
): WorkspaceHooksSummary {
  return loadWorkspaceHooks(workspaceRoot, defaultTimeoutMs);
}
