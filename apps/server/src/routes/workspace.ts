import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { Router } from './router.js';
import { sendJsonError, sendJsonResponse } from '../utils/http.js';
import {
  recordApprovedWorkspaceRoot,
  resolveContextWorkspaceRoot,
} from '../utils/workspaceSecurity.js';
import { st } from '../i18n/index.js';

export interface WorkspaceFileEntry {
  path: string;
  name: string;
  type: 'file' | 'directory';
}

interface WorkspaceFilesCacheEntry {
  files: WorkspaceFileEntry[];
  truncated: boolean;
  expiresAt: number;
}

const WORKSPACE_FILES_CACHE_TTL_MS = 10_000;
const WORKSPACE_FILES_MAX_DEPTH = 8;
const WORKSPACE_FILES_MAX_ENTRIES = 5000;
const MAX_WORKSPACE_FILES_CACHE_ENTRIES = 32;

const IGNORED_WORKSPACE_DIRS = new Set<string>([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.harni-worktrees',
  '.next',
  '.turbo',
  '.cache',
  'out',
  '__pycache__',
  '.venv',
  'target',
]);

const workspaceFilesCache = new Map<string, WorkspaceFilesCacheEntry>();

async function scanWorkspaceFiles(
  rootDir: string,
): Promise<{ files: WorkspaceFileEntry[]; truncated: boolean }> {
  const now = Date.now();
  const cached = workspaceFilesCache.get(rootDir);
  if (cached && cached.expiresAt > now) {
    // Refresh LRU order
    workspaceFilesCache.delete(rootDir);
    workspaceFilesCache.set(rootDir, cached);
    return { files: cached.files, truncated: cached.truncated };
  }
  if (cached) {
    workspaceFilesCache.delete(rootDir);
  }

  const files: WorkspaceFileEntry[] = [];
  let truncated = false;
  const queue: Array<{ absDir: string; relDir: string; depth: number }> = [
    { absDir: rootDir, relDir: '', depth: 0 },
  ];

  while (queue.length > 0 && !truncated) {
    const current = queue.shift()!;
    let entries;
    try {
      entries = await fs.readdir(current.absDir, { withFileTypes: true });
    } catch {
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (files.length >= WORKSPACE_FILES_MAX_ENTRIES) {
        truncated = true;
        break;
      }
      if (entry.isSymbolicLink()) continue;

      const isDir = entry.isDirectory();
      const isFile = entry.isFile();
      if (!isDir && !isFile) continue;

      if (isDir && IGNORED_WORKSPACE_DIRS.has(entry.name)) {
        continue;
      }

      const relPath = current.relDir ? `${current.relDir}/${entry.name}` : entry.name;
      files.push({
        path: relPath,
        name: entry.name,
        type: isDir ? 'directory' : 'file',
      });

      if (isDir && current.depth + 1 < WORKSPACE_FILES_MAX_DEPTH) {
        queue.push({
          absDir: path.join(current.absDir, entry.name),
          relDir: relPath,
          depth: current.depth + 1,
        });
      }
    }
  }

  for (const [key, entry] of workspaceFilesCache) {
    if (entry.expiresAt <= now) {
      workspaceFilesCache.delete(key);
    }
  }
  while (workspaceFilesCache.size >= MAX_WORKSPACE_FILES_CACHE_ENTRIES) {
    const oldestKey = workspaceFilesCache.keys().next().value;
    if (oldestKey === undefined) break;
    workspaceFilesCache.delete(oldestKey);
  }

  workspaceFilesCache.set(rootDir, {
    files,
    truncated,
    expiresAt: now + WORKSPACE_FILES_CACHE_TTL_MS,
  });

  return { files, truncated };
}

function rankAndFilterWorkspaceFiles(
  entries: WorkspaceFileEntry[],
  rawQuery: string,
  limit: number,
): { files: WorkspaceFileEntry[]; hasMore: boolean } {
  const q = rawQuery.trim().toLowerCase();
  if (!q) {
    return {
      files: entries.slice(0, limit),
      hasMore: entries.length > limit,
    };
  }

  const scored: Array<{ entry: WorkspaceFileEntry; rank: number }> = [];
  for (const entry of entries) {
    const nameLower = entry.name.toLowerCase();
    const pathLower = entry.path.toLowerCase();
    if (nameLower.startsWith(q)) {
      scored.push({ entry, rank: 0 });
    } else if (nameLower.includes(q)) {
      scored.push({ entry, rank: 1 });
    } else if (pathLower.includes(q)) {
      scored.push({ entry, rank: 2 });
    }
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.entry.path.length !== b.entry.path.length) {
      return a.entry.path.length - b.entry.path.length;
    }
    return a.entry.path.localeCompare(b.entry.path);
  });

  return {
    files: scored.slice(0, limit).map((item) => item.entry),
    hasMore: scored.length > limit,
  };
}

export function registerWorkspaceRoutes(router: Router): void {
  router.get('/api/workspace', async ({ res, url, ctx, locale }) => {
    try {
      const queryWorkspaceRoot = url.searchParams.get('workspaceRoot') || undefined;
      const authorizedRoot = resolveContextWorkspaceRoot(ctx, queryWorkspaceRoot);
      const info = await ctx.fsService.getWorkspaceInfo(authorizedRoot);
      sendJsonResponse(res, 200, info);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  router.get('/api/workspace/files', async ({ res, url, ctx, locale }) => {
    try {
      const queryWorkspaceRoot = url.searchParams.get('workspaceRoot') || undefined;
      const authorizedRoot = resolveContextWorkspaceRoot(ctx, queryWorkspaceRoot);
      const query = url.searchParams.get('query') || '';
      const rawLimit = Number(url.searchParams.get('limit'));
      const limit =
        Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(100, Math.floor(rawLimit)) : 30;

      const scanned = await scanWorkspaceFiles(authorizedRoot);
      const { files, hasMore } = rankAndFilterWorkspaceFiles(scanned.files, query, limit);
      sendJsonResponse(res, 200, {
        files,
        truncated: scanned.truncated || hasMore,
      });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  router.get('/api/workspace/browse-directory', async ({ res, ctx, locale }) => {
    try {
      const { execFile } = await import('node:child_process');
      const isWin = process.platform === 'win32';
      const isMac = process.platform === 'darwin';
      const dialogPrompt = st(locale, 'workspace.browseDialogPrompt').replace(/[\r\n\0]/g, ' ');

      const handleResult = (stdout: string) => {
        if (res.writableEnded || res.destroyed) return;
        const selectedPath = (stdout || '').trim().split(/\r?\n/)[0] || '';
        if (selectedPath) {
          recordApprovedWorkspaceRoot(ctx.approvedWorkspaceRoots, selectedPath);
          const name = path.basename(selectedPath) || selectedPath;
          sendJsonResponse(res, 200, { path: selectedPath, name });
        } else {
          sendJsonResponse(res, 200, { cancelled: true });
        }
      };

      if (isWin) {
        const escapedWinPrompt = dialogPrompt.replace(/'/g, "''");
        const psScript =
          `Add-Type -AssemblyName System.Windows.Forms; ` +
          `$f = New-Object System.Windows.Forms.FolderBrowserDialog; ` +
          `$f.Description = '${escapedWinPrompt}'; ` +
          `$f.ShowNewFolderButton = $true; ` +
          `if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::WriteLine($f.SelectedPath) }`;
        execFile(
          'powershell.exe',
          ['-NoProfile', '-Command', psScript],
          { timeout: 60000, windowsHide: true },
          (_error, stdout) => handleResult(stdout),
        );
        return;
      } else if (isMac) {
        const macScript = [
          'on run argv',
          '  set promptText to item 1 of argv',
          '  return POSIX path of (choose folder with prompt promptText)',
          'end run',
        ].join('\n');
        execFile(
          'osascript',
          ['-e', macScript, '--', dialogPrompt],
          { timeout: 60000 },
          (_error, stdout) => handleResult(stdout),
        );
        return;
      } else {
        // Linux (zenity)
        execFile(
          'zenity',
          ['--file-selection', '--directory', `--title=${dialogPrompt}`],
          { timeout: 60000 },
          (_error, stdout) => handleResult(stdout),
        );
        return;
      }
    } catch (err: unknown) {
      if (!res.headersSent && !res.writableEnded && !res.destroyed) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        sendJsonResponse(res, 500, { error: errorMsg });
      }
    }
  });
}
