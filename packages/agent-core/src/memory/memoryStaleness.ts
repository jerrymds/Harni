import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { MemoryItem, MemoryStalenessReport } from '@harni/types';
import type { GitCheckpointService } from '../git/gitCheckpointService.js';
import { resolveSafePath } from '../utils/pathSecurity.js';
import type { MemoryService } from './memoryService.js';

const VALID_GIT_COMMIT_PATTERN = /^[0-9a-f]{4,64}$/i;

function isValidGitCommitHash(commit?: string): commit is string {
  return Boolean(commit && VALID_GIT_COMMIT_PATTERN.test(commit));
}

function normalizeNumstatFilePath(rawPath: string): string {
  let cleaned = rawPath.trim().replace(/^"(.*)"$/, '$1').replace(/\\/g, '/');
  if (cleaned.includes('=>')) {
    const braceMatch = cleaned.match(/^(.*)\{[^}]*=>\s*([^}]*)\}(.*)$/);
    if (braceMatch) {
      cleaned = `${braceMatch[1]}${braceMatch[2]}${braceMatch[3]}`.replace(/\/+/g, '/');
    } else {
      const arrowParts = cleaned.split('=>');
      cleaned = (arrowParts[arrowParts.length - 1] ?? '').trim();
    }
  }
  return cleaned.replace(/^\/+/, '');
}

function parseGitDiffNumstatPerFile(stdout: string): Map<string, number> {
  const perFile = new Map<string, number>();
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\t+/);
    if (parts.length < 3) continue;
    const added = Number.parseInt(parts[0] ?? '0', 10);
    const deleted = Number.parseInt(parts[1] ?? '0', 10);
    const linesChanged =
      (Number.isFinite(added) && added > 0 ? added : 0) +
      (Number.isFinite(deleted) && deleted > 0 ? deleted : 0);
    const normPath = normalizeNumstatFilePath(parts.slice(2).join('\t'));
    if (normPath) {
      perFile.set(normPath, (perFile.get(normPath) ?? 0) + linesChanged);
    }
  }
  return perFile;
}

/**
 * Checks workspace memories with `relatedFiles` for staleness when referenced files
 * are deleted or significantly modified in Git history since memory creation.
 */
export class MemoryStalenessChecker {
  constructor(
    private readonly memoryService: MemoryService,
    private readonly gitCheckpointService?: GitCheckpointService,
  ) {}

  public async checkWorkspaceStaleness(
    workspaceRoot: string,
    options?: { diffLineThreshold?: number },
  ): Promise<MemoryStalenessReport> {
    const diffLineThreshold = options?.diffLineThreshold ?? 50;
    const store = this.memoryService.getStore();
    const memories = store.listWorkspaceMemoriesWithFiles(workspaceRoot);

    const isRepo = this.gitCheckpointService
      ? await this.gitCheckpointService.isGitRepo(workspaceRoot)
      : false;

    let checkedCount = 0;
    let staleCount = 0;
    let verifiedCount = 0;
    const staleIds: string[] = [];

    const surviving: Array<{ memory: MemoryItem; existingFiles: string[] }> = [];
    const filesByCommit = new Map<string, Set<string>>();

    for (const memory of memories) {
      checkedCount++;

      const existingFiles: string[] = [];
      let missingFileReason: string | null = null;

      for (const file of memory.relatedFiles) {
        let resolved: string;
        try {
          resolved = resolveSafePath(file, workspaceRoot);
        } catch {
          // Skip paths outside workspace root
          continue;
        }

        try {
          await fs.access(resolved);
          const relPosix = path.relative(workspaceRoot, resolved).replace(/\\/g, '/');
          existingFiles.push(relPosix || file);
        } catch {
          missingFileReason = `關聯檔案已不存在: ${file}`;
          break;
        }
      }

      if (missingFileReason) {
        store.markStale(memory.id, true, missingFileReason);
        staleCount++;
        staleIds.push(memory.id);
        continue;
      }

      surviving.push({ memory, existingFiles });

      if (
        isRepo &&
        this.gitCheckpointService &&
        isValidGitCommitHash(memory.gitCommit) &&
        existingFiles.length > 0
      ) {
        let commitFiles = filesByCommit.get(memory.gitCommit);
        if (!commitFiles) {
          commitFiles = new Set<string>();
          filesByCommit.set(memory.gitCommit, commitFiles);
        }
        for (const f of existingFiles) {
          commitFiles.add(f);
        }
      }
    }

    const diffByCommit = new Map<string, Map<string, number> | 'error'>();
    if (isRepo && this.gitCheckpointService) {
      for (const [commit, fileSet] of filesByCommit.entries()) {
        const diffRes = await this.gitCheckpointService.runGit(
          ['-c', 'core.quotepath=false', 'diff', '--numstat', commit, '--', ...Array.from(fileSet)],
          workspaceRoot,
          5000,
        );
        if (diffRes.exitCode !== 0) {
          diffByCommit.set(commit, 'error');
        } else {
          diffByCommit.set(commit, parseGitDiffNumstatPerFile(diffRes.stdout || ''));
        }
      }
    }

    for (const { memory, existingFiles } of surviving) {
      if (
        isRepo &&
        this.gitCheckpointService &&
        isValidGitCommitHash(memory.gitCommit) &&
        existingFiles.length > 0
      ) {
        const diffResult = diffByCommit.get(memory.gitCommit);
        if (diffResult === 'error') {
          continue;
        }
        if (diffResult) {
          let totalLines = 0;
          for (const relFile of existingFiles) {
            const normTarget = relFile.replace(/\\/g, '/').replace(/^\/+/, '');
            const direct = diffResult.get(normTarget);
            if (direct !== undefined) {
              totalLines += direct;
            } else {
              for (const [diffPath, lines] of diffResult.entries()) {
                if (diffPath.endsWith(`/${normTarget}`)) {
                  totalLines += lines;
                }
              }
            }
          }
          if (totalLines >= diffLineThreshold) {
            store.markStale(
              memory.id,
              true,
              `關聯檔案自記憶建立後已大幅修改 (${totalLines} 行變更)`,
            );
            staleCount++;
            staleIds.push(memory.id);
            continue;
          }
        }
      }

      store.markStale(memory.id, false, null);
      verifiedCount++;
    }

    return {
      checkedCount,
      staleCount,
      verifiedCount,
      staleIds,
    };
  }

  public async verifyMemory(
    id: string,
    workspaceRoot?: string,
  ): Promise<MemoryItem | null> {
    let headCommit = '';
    if (workspaceRoot?.trim() && this.gitCheckpointService) {
      const isRepo = await this.gitCheckpointService.isGitRepo(workspaceRoot);
      if (isRepo) {
        headCommit = await this.gitCheckpointService.getHeadCommit(workspaceRoot);
      }
    }

    return this.memoryService.getStore().verifyMemory(id, headCommit || undefined);
  }
}
