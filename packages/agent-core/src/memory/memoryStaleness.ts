import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { MemoryItem, MemoryStalenessReport } from '@harni/types';
import type { GitCheckpointService } from '../git/gitCheckpointService.js';
import { resolveSafePath } from '../utils/pathSecurity.js';
import type { MemoryService } from './memoryService.js';

function parseGitDiffNumstatTotalLines(stdout: string): number {
  let total = 0;
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\t+/);
    if (parts.length < 2) continue;
    const added = Number.parseInt(parts[0] ?? '0', 10);
    const deleted = Number.parseInt(parts[1] ?? '0', 10);
    if (Number.isFinite(added) && added > 0) total += added;
    if (Number.isFinite(deleted) && deleted > 0) total += deleted;
  }
  return total;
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
    const headCommit =
      isRepo && this.gitCheckpointService
        ? await this.gitCheckpointService.getHeadCommit(workspaceRoot)
        : '';

    let checkedCount = 0;
    let staleCount = 0;
    let verifiedCount = 0;
    const staleIds: string[] = [];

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

      if (
        isRepo &&
        this.gitCheckpointService &&
        memory.gitCommit &&
        headCommit &&
        memory.gitCommit !== headCommit &&
        existingFiles.length > 0
      ) {
        const diffRes = await this.gitCheckpointService.runGit(
          ['diff', '--numstat', `${memory.gitCommit}..${headCommit}`, '--', ...existingFiles],
          workspaceRoot,
          5000,
        );
        if (diffRes.exitCode === 0 && diffRes.stdout) {
          const totalLines = parseGitDiffNumstatTotalLines(diffRes.stdout);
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
