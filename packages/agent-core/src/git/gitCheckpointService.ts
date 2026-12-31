import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  stripEdgeChars,
  type CheckpointInfo,
  type CreatePullRequestParams,
  type CreatePullRequestResult,
  type FileDiff,
  type WorktreeStatusInfo,
  type GitBranchInfo,
  type GitBranchesResponse,
  type GitBranchSwitchResult,
  type GitChangedFileItem,
  type GitChangedFileStatus,
  type GitFileRevertResult,
  type GitWorkingTreeChangesResponse,
} from '@harni/types';
import { resolveSafePath } from '../utils/pathSecurity.js';

const execFileAsync = promisify(execFile);

const ALLOWED_GIT_SUBCOMMANDS = new Map<string, string>([
  ['rev-parse', 'rev-parse'],
  ['symbolic-ref', 'symbolic-ref'],
  ['branch', 'branch'],
  ['checkout', 'checkout'],
  ['status', 'status'],
  ['diff', 'diff'],
  ['show', 'show'],
  ['ls-files', 'ls-files'],
  ['restore', 'restore'],
  ['cat-file', 'cat-file'],
  ['reset', 'reset'],
  ['stash', 'stash'],
  ['update-ref', 'update-ref'],
  ['worktree', 'worktree'],
  ['add', 'add'],
  ['commit', 'commit'],
  ['merge', 'merge'],
  ['remote', 'remote'],
  ['push', 'push'],
]);

const ALLOWED_GIT_FLAGS = new Map<string, string>([
  ['--abbrev-ref', '--abbrev-ref'],
  ['--short', '--short'],
  ['--format=%(HEAD)|%(refname:short)|%(objectname:short)', '--format=%(HEAD)|%(refname:short)|%(objectname:short)'],
  ['-b', '-b'],
  ['--porcelain', '--porcelain'],
  ['--porcelain=v1', '--porcelain=v1'],
  ['-uall', '-uall'],
  ['-z', '-z'],
  ['--stat', '--stat'],
  ['--numstat', '--numstat'],
  ['--cached', '--cached'],
  ['--error-unmatch', '--error-unmatch'],
  ['--', '--'],
  ['--source=HEAD', '--source=HEAD'],
  ['--staged', '--staged'],
  ['--worktree', '--worktree'],
  ['-e', '-e'],
  ['--git-dir', '--git-dir'],
  ['--hard', '--hard'],
  ['--force', '--force'],
  ['-D', '-D'],
  ['-A', '-A'],
  ['-m', '-m'],
  ['--no-edit', '--no-edit'],
  ['--abort', '--abort'],
  ['-u', '-u'],
  ['-d', '-d'],
  ['--list', '--list'],
]);

function sanitizeGitArgs(args: string[]): string[] {
  if (!Array.isArray(args) || args.length === 0) {
    throw new Error('Invalid git arguments: command must not be empty');
  }

  const sanitized: string[] = [];
  let idx = 0;

  if (args[0] === '-c' && args[1] === 'core.quotepath=false') {
    sanitized.push('-c', 'core.quotepath=false');
    idx = 2;
  }

  const rawSubcommand = args[idx];
  const safeSubcommand =
    typeof rawSubcommand === 'string' ? ALLOWED_GIT_SUBCOMMANDS.get(rawSubcommand) : undefined;
  if (!safeSubcommand) {
    throw new Error(`Disallowed git subcommand: ${String(rawSubcommand)}`);
  }
  sanitized.push(safeSubcommand);
  idx += 1;

  let afterDoubleDash = false;
  for (; idx < args.length; idx += 1) {
    const arg = args[idx];
    if (typeof arg !== 'string' || arg.includes('\0')) {
      throw new Error('Invalid git argument');
    }
    if (arg.startsWith('-')) {
      if (afterDoubleDash) {
        sanitized.push(`./${arg}`);
      } else {
        if (arg === '-u' && safeSubcommand !== 'push') {
          throw new Error(`Disallowed git option: ${arg}`);
        }
        const safeFlag = ALLOWED_GIT_FLAGS.get(arg);
        if (!safeFlag) {
          throw new Error(`Disallowed git option: ${arg}`);
        }
        sanitized.push(safeFlag);
        if (safeFlag === '--') {
          afterDoubleDash = true;
        }
      }
    } else {
      sanitized.push(arg);
    }
  }

  return sanitized;
}

export interface CheckpointRecord extends CheckpointInfo {
  workspaceRoot: string;
  dirtyFilesBefore?: string[];
  untrackedFilesBefore?: string[];
}

export interface ActiveWorktreeRecord {
  sessionId: string;
  workspaceRoot: string;
  worktreePath: string;
  branch: string;
  createdAt: number;
}

export class GitCheckpointService {
  private checkpoints = new Map<string, CheckpointRecord>();
  private activeWorktrees = new Map<string, ActiveWorktreeRecord>();
  private excludedRoots = new Set<string>();
  private readonly mergeLocks = new Map<string, Promise<void>>();
  public maxRetainedCheckpoints: number = 5;

  private async withMergeLock<T>(workspaceRoot: string, fn: () => Promise<T>): Promise<T> {
    const key = path.resolve(workspaceRoot);
    const prev = this.mergeLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => current, () => current);
    this.mergeLocks.set(key, tail);

    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (this.mergeLocks.get(key) === tail) {
        this.mergeLocks.delete(key);
      }
    }
  }

  /**
   * Low-level Git command execution, isolated for testability and custom environment overrides
   */
  public async executeGit(
    args: string[],
    options: {
      cwd: string;
      timeout: number;
      windowsHide: boolean;
      maxBuffer: number;
    },
  ): Promise<{ stdout: string; stderr: string }> {
    const safeArgs = sanitizeGitArgs(args);
    return execFileAsync('git', safeArgs, options);
  }

  /**
   * Low-level GitHub CLI (gh) execution using execFile argument array (no shell interpolation)
   */
  public async executeGh(
    args: string[],
    options: {
      cwd: string;
      timeout: number;
      windowsHide: boolean;
      maxBuffer: number;
    },
  ): Promise<{ stdout: string; stderr: string }> {
    return execFileAsync('gh', args, options);
  }

  /**
   * Run a Git command in the specified directory
   */
  public async runGit(
    args: string[],
    cwd: string,
    timeoutMs: number = 60000,
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    try {
      const { stdout, stderr } = await this.executeGit(args, {
        cwd,
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 20 * 1024 * 1024,
      });
      return { stdout: stdout.trim(), stderr: stderr.trim(), exitCode: 0 };
    } catch (err: unknown) {
      const error = err as {
        stdout?: string;
        stderr?: string;
        code?: number | string;
        message?: string;
        killed?: boolean;
        signal?: string;
      };
      const isTimeout =
        error.killed ||
        error.code === 'ETIMEDOUT' ||
        error.signal === 'SIGTERM' ||
        Boolean(error.message && error.message.includes('TIMEDOUT'));
      let stderrMsg = (error.stderr || error.message || '').trim();
      if (isTimeout) {
        const timeoutNotice = `(Git 命令執行逾時已強制終止: 超過 ${Math.round(timeoutMs / 1000)} 秒)`;
        stderrMsg = stderrMsg ? `${stderrMsg} ${timeoutNotice}` : timeoutNotice;
      }
      return {
        stdout: (error.stdout || '').trim(),
        stderr: stderrMsg,
        exitCode: typeof error.code === 'number' ? error.code : 1,
      };
    }
  }

  /**
   * Check if a directory is inside a Git repository
   */
  public async isGitRepo(workspaceRoot: string): Promise<boolean> {
    try {
      await fs.stat(path.join(workspaceRoot, '.git'));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Get the current HEAD commit hash
   */
  public async getHeadCommit(workspaceRoot: string): Promise<string> {
    const { stdout, exitCode } = await this.runGit(['rev-parse', 'HEAD'], workspaceRoot);
    if (exitCode === 0 && stdout) {
      return stdout;
    }
    return '';
  }

  /**
   * Get the current branch name (or HEAD if detached)
   */
  public async getCurrentBranch(workspaceRoot: string): Promise<string> {
    const revRes = await this.runGit(
      ['rev-parse', '--abbrev-ref', 'HEAD'],
      workspaceRoot,
    );
    if (revRes.exitCode === 0 && revRes.stdout) {
      return revRes.stdout;
    }
    const symRes = await this.runGit(
      ['symbolic-ref', '--short', 'HEAD'],
      workspaceRoot,
    );
    if (symRes.exitCode === 0 && symRes.stdout) {
      return symRes.stdout;
    }
    return 'HEAD';
  }

  /**
   * List local Git branches with current branch status
   */
  public async listBranches(workspaceRoot: string): Promise<GitBranchesResponse> {
    const isGit = await this.isGitRepo(workspaceRoot);
    if (!isGit) {
      return { isGitRepo: false, currentBranch: '', branches: [] };
    }

    const currentBranch = await this.getCurrentBranch(workspaceRoot);
    const { stdout, exitCode } = await this.runGit(
      ['branch', '--format=%(HEAD)|%(refname:short)|%(objectname:short)'],
      workspaceRoot,
    );

    const branches: GitBranchInfo[] = [];
    if (exitCode === 0 && stdout) {
      const lines = stdout.split('\n');
      for (const line of lines) {
        if (!line.trim()) continue;
        const [headMarker, rawName, rawCommit] = line.split('|');
        const name = (rawName || '').trim();
        if (!name) continue;
        if (name.startsWith('harni/task-') && name !== currentBranch) {
          continue;
        }
        const commit = (rawCommit || '').trim() || undefined;
        const current = headMarker?.trim() === '*' || name === currentBranch;
        branches.push({
          name,
          current,
          ...(commit ? { commit } : {}),
        });
      }
    }

    if (currentBranch && !branches.some((b) => b.name === currentBranch)) {
      branches.unshift({ name: currentBranch, current: true });
    }

    branches.sort((a, b) => {
      if (a.current !== b.current) {
        return a.current ? -1 : 1;
      }
      const getRank = (name: string) => {
        if (name === 'main') return 1;
        if (name === 'master') return 2;
        return 3;
      };
      const rankA = getRank(a.name);
      const rankB = getRank(b.name);
      if (rankA !== rankB) {
        return rankA - rankB;
      }
      return a.name.localeCompare(b.name);
    });

    return { isGitRepo: true, currentBranch, branches };
  }

  /**
   * Switch to an existing branch or create and switch to a new branch
   */
  public async switchBranch(
    workspaceRoot: string,
    branchName: string,
    options?: { create?: boolean },
  ): Promise<GitBranchSwitchResult> {
    const isGit = await this.isGitRepo(workspaceRoot);
    if (!isGit) {
      return { success: false, currentBranch: '', message: '當前工作目錄不是 Git 儲存庫' };
    }

    const target = (branchName || '').trim();
    if (!target || target.startsWith('-') || /[\s~^:?*[\]\\]|\.\./.test(target)) {
      return {
        success: false,
        currentBranch: await this.getCurrentBranch(workspaceRoot),
        message: '無效的分支名稱',
      };
    }

    if (!options?.create) {
      const current = await this.getCurrentBranch(workspaceRoot);
      if (current === target) {
        const list = await this.listBranches(workspaceRoot);
        return {
          success: true,
          currentBranch: current,
          message: `已在分支 ${current}`,
          branches: list.branches,
        };
      }
    }

    const args = options?.create ? ['checkout', '-b', target] : ['checkout', target];
    const res = await this.runGit(args, workspaceRoot);

    if (res.exitCode !== 0) {
      return {
        success: false,
        currentBranch: await this.getCurrentBranch(workspaceRoot),
        message: res.stderr || res.stdout || `切換分支至 ${target} 失敗`,
      };
    }

    const updated = await this.listBranches(workspaceRoot);
    return {
      success: true,
      currentBranch: updated.currentBranch,
      message: `已切換至分支 ${updated.currentBranch}`,
      branches: updated.branches,
    };
  }

  /**
   * Get uncommitted and untracked file statuses
   */
  public async getStatus(
    workspaceRoot: string,
  ): Promise<{ isDirty: boolean; files: string[]; untracked: string[] }> {
    let stdout = '';
    try {
      const res = await this.executeGit(
        ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-uall', '.'],
        {
          cwd: workspaceRoot,
          timeout: 10000,
          windowsHide: true,
          maxBuffer: 20 * 1024 * 1024,
        },
      );
      stdout = res.stdout;
    } catch {
      return { isDirty: false, files: [], untracked: [] };
    }

    if (!stdout) {
      return { isDirty: false, files: [], untracked: [] };
    }

    // Never call .trim() on porcelain stdout before slicing status/path columns;
    // a leading space on line 1 (e.g. " M hello.txt") would be stripped and corrupt the filename.
    const lines = stdout.split(/\r?\n/).filter((l) => l.length >= 4);
    const files: string[] = [];
    const untracked: string[] = [];

    for (const line of lines) {
      const status = line.slice(0, 2);
      let rawPath = line.slice(3);
      if (status.includes('R') && rawPath.includes(' -> ')) {
        rawPath = rawPath.slice(rawPath.indexOf(' -> ') + 4);
      }
      const filePath = this.normalizePosixPath(this.unquoteGitPath(rawPath));
      if (!filePath) continue;
      if (status.includes('?')) {
        untracked.push(filePath);
      } else {
        files.push(filePath);
      }
    }

    return {
      isDirty: files.length > 0 || untracked.length > 0,
      files,
      untracked,
    };
  }

  private unquoteGitPath(rawPath: string): string {
    const trimmed = rawPath.trim();
    if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
      return trimmed
        .slice(1, -1)
        .replace(/\\(["\\tn])/g, (_match, ch: string) =>
          ch === 't' ? '\t' : ch === 'n' ? '\n' : ch,
        );
    }
    return trimmed;
  }

  private normalizePosixPath(relPath: string): string {
    return relPath.replace(/\\/g, '/');
  }

  private resolveSafePosixRelPath(
    workspaceRoot: string,
    filePath: string,
  ): { safeAbsPath: string; posixRelPath: string } {
    if (!filePath || !filePath.trim()) {
      throw new Error('Invalid file path: path cannot be empty');
    }
    const safeAbsPath = resolveSafePath(filePath, workspaceRoot);
    const relPath = path.relative(path.resolve(workspaceRoot), safeAbsPath);
    const posixRelPath = relPath.split(path.sep).join('/');
    if (!posixRelPath || posixRelPath === '.') {
      throw new Error(`Invalid file path: '${filePath}'`);
    }
    return { safeAbsPath, posixRelPath };
  }

  private resolveNumstatDestPath(rawPath: string): string {
    const unquoted = this.unquoteGitPath(rawPath);
    const braceMatch = /^(.*)\{[^}]* => ([^}]*)\}(.*)$/.exec(unquoted);
    if (braceMatch) {
      return this.normalizePosixPath(
        `${braceMatch[1]}${braceMatch[2]}${braceMatch[3]}`.replace(/\/+/g, '/'),
      );
    }
    const arrowIdx = unquoted.indexOf(' => ');
    if (arrowIdx !== -1) {
      return this.normalizePosixPath(this.unquoteGitPath(unquoted.slice(arrowIdx + 4)));
    }
    return this.normalizePosixPath(unquoted);
  }

  private async estimateUntrackedLineCount(
    workspaceRoot: string,
    posixRelPath: string,
  ): Promise<number> {
    try {
      const safeAbsPath = resolveSafePath(posixRelPath, workspaceRoot);
      const stat = await fs.stat(safeAbsPath);
      if (!stat.isFile() || stat.size > 512 * 1024) {
        return 0;
      }
      const buf = await fs.readFile(safeAbsPath);
      if (buf.includes(0)) {
        return 0;
      }
      const text = buf.toString('utf-8');
      if (text.length === 0) {
        return 0;
      }
      const lines = text.split(/\r?\n/);
      return text.endsWith('\n') ? Math.max(1, lines.length - 1) : lines.length;
    } catch {
      return 0;
    }
  }

  /**
   * List working tree changed files with status and line diff stats
   */
  public async getWorkingTreeChanges(
    workspaceRoot: string,
  ): Promise<GitWorkingTreeChangesResponse> {
    const isGit = await this.isGitRepo(workspaceRoot);
    if (!isGit) {
      return {
        isGitRepo: false,
        files: [],
        totalAdditions: 0,
        totalDeletions: 0,
      };
    }

    let statusStdout = '';
    try {
      const res = await this.executeGit(['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-uall'], {
        cwd: workspaceRoot,
        timeout: 15000,
        windowsHide: true,
        maxBuffer: 20 * 1024 * 1024,
      });
      statusStdout = res.stdout;
    } catch {
      return {
        isGitRepo: true,
        files: [],
        totalAdditions: 0,
        totalDeletions: 0,
      };
    }

    const statusLines = statusStdout.split(/\r?\n/).filter((line) => line.length >= 4);
    const parsedEntries: Array<{ path: string; status: GitChangedFileStatus }> = [];
    const seenPaths = new Set<string>();

    for (const line of statusLines) {
      const xy = line.slice(0, 2);
      const x = xy[0] ?? ' ';
      const y = xy[1] ?? ' ';
      const rawRest = line.slice(3);

      let status: GitChangedFileStatus = 'modified';
      let rawFilePath = rawRest;

      if (xy === '??') {
        status = 'untracked';
      } else if (x === 'R' || y === 'R') {
        status = 'renamed';
        const arrowIdx = rawRest.indexOf(' -> ');
        if (arrowIdx !== -1) {
          rawFilePath = rawRest.slice(arrowIdx + 4);
        }
      } else if (x === 'A' || y === 'A') {
        status = 'added';
      } else if (x === 'D' || y === 'D') {
        status = 'deleted';
      } else {
        status = 'modified';
      }

      const posixPath = this.normalizePosixPath(this.unquoteGitPath(rawFilePath));
      if (!posixPath || seenPaths.has(posixPath)) continue;
      seenPaths.add(posixPath);
      parsedEntries.push({ path: posixPath, status });
    }

    // Collect line stats via git diff --numstat HEAD (fallback to git diff --numstat if HEAD doesn't exist yet)
    const numstatMap = new Map<string, { additions: number; deletions: number }>();
    const parseNumstat = (stdout: string) => {
      for (const rawLine of stdout.split(/\r?\n/)) {
        if (!rawLine) continue;
        const parts = rawLine.split('\t');
        if (parts.length < 3) continue;
        const addVal = parts[0] === '-' ? 0 : parseInt(parts[0] || '0', 10) || 0;
        const delVal = parts[1] === '-' ? 0 : parseInt(parts[1] || '0', 10) || 0;
        const destPath = this.resolveNumstatDestPath(parts.slice(2).join('\t'));
        const prev = numstatMap.get(destPath) || { additions: 0, deletions: 0 };
        numstatMap.set(destPath, {
          additions: prev.additions + addVal,
          deletions: prev.deletions + delVal,
        });
      }
    };

    try {
      const headDiff = await this.executeGit(['-c', 'core.quotepath=false', 'diff', '--numstat', 'HEAD'], {
        cwd: workspaceRoot,
        timeout: 15000,
        windowsHide: true,
        maxBuffer: 20 * 1024 * 1024,
      });
      parseNumstat(headDiff.stdout);
    } catch {
      // HEAD may not exist yet in a newly initialized repository
      const unstaged = await this.runGit(['-c', 'core.quotepath=false', 'diff', '--numstat'], workspaceRoot, 15000);
      if (unstaged.exitCode === 0 && unstaged.stdout) {
        parseNumstat(unstaged.stdout);
      }
      const staged = await this.runGit(['-c', 'core.quotepath=false', 'diff', '--numstat', '--cached'], workspaceRoot, 15000);
      if (staged.exitCode === 0 && staged.stdout) {
        parseNumstat(staged.stdout);
      }
    }

    const files: GitChangedFileItem[] = [];
    let totalAdditions = 0;
    let totalDeletions = 0;

    for (const entry of parsedEntries) {
      const stats = numstatMap.get(entry.path);
      let additions = stats?.additions ?? 0;
      const deletions = stats?.deletions ?? 0;

      if (entry.status === 'untracked' && !stats) {
        additions = await this.estimateUntrackedLineCount(workspaceRoot, entry.path);
      }

      totalAdditions += additions;
      totalDeletions += deletions;
      files.push({
        path: entry.path,
        status: entry.status,
        additions,
        deletions,
      });
    }

    files.sort((a, b) => a.path.localeCompare(b.path));

    return {
      isGitRepo: true,
      files,
      totalAdditions,
      totalDeletions,
    };
  }

  /**
   * Retrieve HEAD vs working tree file contents for Diff Viewer
   */
  public async getFileDiffContents(
    workspaceRoot: string,
    filePath: string,
  ): Promise<FileDiff> {
    const MAX_DIFF_FILE_BYTES = 5 * 1024 * 1024;
    const { safeAbsPath, posixRelPath } = this.resolveSafePosixRelPath(workspaceRoot, filePath);

    let originalContent = '';
    let originalExists = false;
    try {
      const showRes = await this.executeGit(['show', `HEAD:${posixRelPath}`], {
        cwd: workspaceRoot,
        timeout: 15000,
        windowsHide: true,
        maxBuffer: MAX_DIFF_FILE_BYTES,
      });
      if (showRes.stdout.includes('\0')) {
        throw new Error(`Cannot diff binary file '${posixRelPath}'.`);
      }
      originalContent = showRes.stdout;
      originalExists = true;
    } catch (err: unknown) {
      if (err instanceof Error && err.message.startsWith('Cannot diff binary file')) {
        throw err;
      }
      originalContent = '';
      originalExists = false;
    }

    let modifiedContent = '';
    let diskExists = false;
    try {
      const stat = await fs.stat(safeAbsPath);
      if (!stat.isFile()) {
        throw new Error(`Cannot diff non-regular file '${posixRelPath}'.`);
      }
      if (stat.size > MAX_DIFF_FILE_BYTES) {
        throw new Error(
          `File '${posixRelPath}' exceeds max diff size limit (${MAX_DIFF_FILE_BYTES} bytes).`,
        );
      }
      const buf = await fs.readFile(safeAbsPath);
      const checkLen = Math.min(buf.length, 8192);
      for (let i = 0; i < checkLen; i += 1) {
        if (buf[i] === 0) {
          throw new Error(`Cannot diff binary file '${posixRelPath}'.`);
        }
      }
      modifiedContent = buf.toString('utf-8');
      diskExists = true;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        modifiedContent = '';
        diskExists = false;
      } else {
        throw err;
      }
    }

    return {
      path: posixRelPath,
      originalContent,
      newContent: modifiedContent,
      ...(!originalExists && diskExists ? { isNewFile: true } : {}),
      ...(originalExists && !diskExists ? { isDeleted: true } : {}),
    };
  }

  /**
   * Revert a single tracked or untracked file back to HEAD (or remove if untracked)
   */
  public async revertSingleFile(
    workspaceRoot: string,
    filePath: string,
  ): Promise<GitFileRevertResult> {
    const { safeAbsPath, posixRelPath } = this.resolveSafePosixRelPath(workspaceRoot, filePath);

    const isGit = await this.isGitRepo(workspaceRoot);
    if (!isGit) {
      return {
        success: false,
        path: posixRelPath,
        message: '當前工作目錄不是 Git 儲存庫',
      };
    }

    const lsRes = await this.runGit(
      ['ls-files', '--error-unmatch', '--', posixRelPath],
      workspaceRoot,
      10000,
    );

    if (lsRes.exitCode === 0) {
      const checkoutRes = await this.runGit(
        ['checkout', 'HEAD', '--', posixRelPath],
        workspaceRoot,
        15000,
      );
      if (checkoutRes.exitCode === 0) {
        return {
          success: true,
          path: posixRelPath,
          message: `已還原檔案 ${posixRelPath}`,
        };
      }

      const restoreRes = await this.runGit(
        ['restore', '--source=HEAD', '--staged', '--worktree', '--', posixRelPath],
        workspaceRoot,
        15000,
      );
      if (restoreRes.exitCode === 0) {
        return {
          success: true,
          path: posixRelPath,
          message: `已還原檔案 ${posixRelPath}`,
        };
      }

      // If newly staged file does not exist in HEAD yet, unstage and unlink
      const headExistsRes = await this.runGit(
        ['cat-file', '-e', `HEAD:${posixRelPath}`],
        workspaceRoot,
        10000,
      );
      if (headExistsRes.exitCode !== 0) {
        await this.runGit(['reset', 'HEAD', '--', posixRelPath], workspaceRoot, 10000);
        try {
          await fs.unlink(safeAbsPath);
        } catch (err: unknown) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            return {
              success: false,
              path: posixRelPath,
              message: `移除新增檔案失敗: ${err instanceof Error ? err.message : String(err)}`,
            };
          }
        }
        return {
          success: true,
          path: posixRelPath,
          message: `已移除新增並暫存的檔案 ${posixRelPath}`,
        };
      }

      return {
        success: false,
        path: posixRelPath,
        message:
          restoreRes.stderr ||
          checkoutRes.stderr ||
          `還原檔案 ${posixRelPath} 失敗`,
      };
    }

    // Untracked file -> unlink from disk
    try {
      await fs.unlink(safeAbsPath);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        return {
          success: false,
          path: posixRelPath,
          message: `刪除未追蹤檔案失敗: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    return {
      success: true,
      path: posixRelPath,
      message: `已刪除未追蹤檔案 ${posixRelPath}`,
    };
  }

  /**
   * Ensure .harni-worktrees is ignored locally via .git/info/exclude
   */
  public async ensureGitExclude(workspaceRoot: string): Promise<void> {
    if (this.excludedRoots.has(workspaceRoot)) return;
    this.excludedRoots.add(workspaceRoot);
    try {
      const gitDirRes = await this.runGit(['rev-parse', '--git-dir'], workspaceRoot);
      if (gitDirRes.exitCode !== 0) return;
      const gitDir = path.resolve(workspaceRoot, gitDirRes.stdout);
      const excludeFile = path.join(gitDir, 'info', 'exclude');
      let content = '';
      try {
        content = await fs.readFile(excludeFile, 'utf-8');
      } catch {
        // file doesn't exist yet, create info dir
        await fs.mkdir(path.join(gitDir, 'info'), { recursive: true });
      }

      if (!content.includes('.harni-worktrees')) {
        content += '\n# Harni Worktrees\n.harni-worktrees\n.harni-worktrees/**\n.harni/snapshots\n';
        await fs.writeFile(excludeFile, content, 'utf-8');
      }
    } catch {
      // safe to ignore
    }
  }

  /**
   * Create a Checkpoint snapshot before an Agent task executes
   */
  public async createCheckpoint(
    workspaceRoot: string,
    options: {
      sessionId: string;
      taskId?: string;
      description?: string;
      isWorktree?: boolean;
      worktreeBranch?: string;
      worktreePath?: string;
    },
  ): Promise<CheckpointInfo> {
    const id = `ckpt_${options.sessionId}_${Date.now()}`;
    const isGit = await this.isGitRepo(workspaceRoot);
    let commitHash = '';
    let stashRef: string | undefined;
    let dirtyFilesBefore: string[] = [];
    let untrackedFilesBefore: string[] = [];

    if (isGit) {
      await this.ensureGitExclude(workspaceRoot);
      commitHash = await this.getHeadCommit(workspaceRoot);
      const status = await this.getStatus(workspaceRoot);
      dirtyFilesBefore = status.files;
      untrackedFilesBefore = status.untracked;

      if (status.isDirty) {
        // Create a dangling stash commit without clearing the working directory
        const stashRes = await this.runGit(
          ['stash', 'create', `harni-checkpoint-${id}`],
          workspaceRoot,
        );
        if (stashRes.exitCode === 0 && stashRes.stdout) {
          stashRef = stashRes.stdout;
          // Store a dedicated lightweight reference in refs/harni/checkpoints/
          await this.runGit(
            ['update-ref', `refs/harni/checkpoints/${id}`, stashRef],
            workspaceRoot,
          );
        }
      }

      // If no stashRef was needed, update ref to HEAD
      if (!stashRef && commitHash) {
        await this.runGit(
          ['update-ref', `refs/harni/checkpoints/${id}`, commitHash],
          workspaceRoot,
        );
      }
    } else {
      // Non-git fallback: create an in-memory or snapshot record
      commitHash = 'non-git-snapshot';
    }

    const checkpoint: CheckpointRecord = {
      id,
      sessionId: options.sessionId,
      taskId: options.taskId,
      createdAt: Date.now(),
      description: options.description || `Task Checkpoint (${new Date().toLocaleTimeString()})`,
      commitHash,
      isWorktree: !!options.isWorktree,
      worktreeBranch: options.worktreeBranch,
      worktreePath: options.worktreePath,
      stashRef,
      workspaceRoot,
      dirtyFilesBefore,
      untrackedFilesBefore,
      filesCount: dirtyFilesBefore.length + untrackedFilesBefore.length,
    };

    this.checkpoints.set(id, checkpoint);

    // Automatically prune older checkpoints to enforce LRU retention limit
    try {
      await this.pruneCheckpoints(workspaceRoot);
    } catch {
      // Safe to ignore pruning failure during creation
    }

    return this.toCheckpointInfo(checkpoint);
  }

  /**
   * Rollback / Restore workspace to the specified Checkpoint
   */
  public async rollbackCheckpoint(
    workspaceRoot: string,
    checkpointId?: string,
  ): Promise<{ success: boolean; message: string }> {
    let checkpoint: CheckpointRecord | undefined;

    if (checkpointId) {
      checkpoint = this.checkpoints.get(checkpointId);
    } else {
      // Find the most recent checkpoint for this workspace
      const all = Array.from(this.checkpoints.values()).filter(
        (c) => path.resolve(c.workspaceRoot) === path.resolve(workspaceRoot),
      );
      checkpoint = all.sort((a, b) => b.createdAt - a.createdAt)[0];
    }

    if (!checkpoint) {
      return { success: false, message: `找不到 Checkpoint 快照: ${checkpointId || '(最新)'}` };
    }

    // If this checkpoint is associated with an active worktree, discard the worktree
    if (checkpoint.isWorktree && checkpoint.worktreePath) {
      await this.discardWorktree(workspaceRoot, checkpoint.sessionId);
      return {
        success: true,
        message: `已成功捨棄 Worktree 隔離分支並還原主工作區狀態 (${checkpoint.id})`,
      };
    }

    const isGit = await this.isGitRepo(workspaceRoot);
    if (!isGit) {
      return {
        success: true,
        message: `非 Git 專案工作區還原完成 (${checkpoint.id})`,
      };
    }

    try {
      // 1. Reset tracked files to the base commit
      if (checkpoint.commitHash && checkpoint.commitHash !== 'non-git-snapshot') {
        const resetRes = await this.runGit(
          ['reset', '--hard', checkpoint.commitHash],
          workspaceRoot,
          120000,
        );
        if (resetRes.exitCode !== 0) {
          throw new Error(`Git reset failed: ${resetRes.stderr}`);
        }
      }

      // 2. Clean newly created untracked files that did not exist before checkpoint
      const currentStatus = await this.getStatus(workspaceRoot);
      const untrackedBeforeSet = new Set(checkpoint.untrackedFilesBefore || []);

      for (const untrackedFile of currentStatus.untracked) {
        if (!untrackedBeforeSet.has(untrackedFile)) {
          try {
            const absPath = resolveSafePath(untrackedFile, workspaceRoot);
            await fs.rm(absPath, { recursive: true, force: true });
          } catch {
            // ignore cleanup error or unsafe path
          }
        }
      }

      // 3. If there was a stashRef for dirty uncommitted state before task, restore it
      if (checkpoint.stashRef) {
        // Try restoring stash contents
        const restoreRes = await this.runGit(
          ['checkout', checkpoint.stashRef, '--', '.'],
          workspaceRoot,
        );
        if (restoreRes.exitCode !== 0) {
          // Fallback to stash apply
          await this.runGit(['stash', 'apply', checkpoint.stashRef], workspaceRoot);
        }
      }

      return {
        success: true,
        message: `已成功將工作區還原至任務前狀態 (Checkpoint: ${checkpoint.id})`,
      };
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        message: `還原失敗: ${errMsg}`,
      };
    }
  }

  /**
   * Create an isolated Git Worktree for a session
   */
  public async createWorktree(
    workspaceRoot: string,
    sessionId: string,
    baseCommit?: string,
    options?: { timeoutMs?: number; mode?: 'worktree' | 'share' | 'branch'; skipCopyEnv?: boolean },
  ): Promise<{ worktreePath: string; branch: string }> {
    const isGit = await this.isGitRepo(workspaceRoot);
    if (!isGit) {
      throw new Error(`無法建立 Git Worktree: 目錄不是 Git 儲存庫 (${workspaceRoot})`);
    }

    await this.ensureGitExclude(workspaceRoot);

    const safeSessionId = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const branch = `harni/task-${safeSessionId}`;
    const worktreesDir = path.join(workspaceRoot, '.harni-worktrees');
    await fs.mkdir(worktreesDir, { recursive: true });

    const worktreePath = path.join(worktreesDir, safeSessionId);

    // Prune stale worktrees first to clean up orphaned references
    await this.runGit(['worktree', 'prune'], workspaceRoot);

    // If an existing worktree is at this path, remove it first
    try {
      await fs.access(worktreePath);
      await this.runGit(['worktree', 'remove', '--force', worktreePath], workspaceRoot, 60000);
      await fs.rm(worktreePath, { recursive: true, force: true });
      await this.runGit(['worktree', 'prune'], workspaceRoot);
    } catch {
      // not existing, proceed
    }

    // Check if branch already exists and delete it
    await this.runGit(['branch', '-D', branch], workspaceRoot);

    // Add worktree (default 180s timeout to allow large repositories with 10k+ files on Windows)
    const commitTarget = baseCommit || 'HEAD';
    const worktreeTimeout = options?.timeoutMs ?? 180000;
    const addRes = await this.runGit(
      ['worktree', 'add', '-b', branch, worktreePath, commitTarget],
      workspaceRoot,
      worktreeTimeout,
    );

    if (addRes.exitCode !== 0) {
      // Clean up partially created worktree and branch on failure
      try {
        await this.runGit(['worktree', 'remove', '--force', worktreePath], workspaceRoot, 60000);
        await fs.rm(worktreePath, { recursive: true, force: true });
        await this.runGit(['worktree', 'prune'], workspaceRoot);
        await this.runGit(['branch', '-D', branch], workspaceRoot);
      } catch {
        // ignore cleanup error
      }
      throw new Error(`Git worktree add 失敗: ${addRes.stderr || addRes.stdout}`);
    }

    // Link dependencies (node_modules, .venv, and optionally .env) via junctions / symlinks
    await this.linkDependencies(workspaceRoot, worktreePath, options?.skipCopyEnv === true);

    if (options?.mode === 'share') {
      await this.copyWorkingTreeState(workspaceRoot, worktreePath);
    }

    const record: ActiveWorktreeRecord = {
      sessionId,
      workspaceRoot,
      worktreePath,
      branch,
      createdAt: Date.now(),
    };
    this.activeWorktrees.set(sessionId, record);

    return { worktreePath, branch };
  }

  /**
   * Link node_modules, .venv, and copy .env into worktree for instant zero-overhead testing
   */
  private async linkDependencies(
    sourceRoot: string,
    worktreePath: string,
    skipCopyEnv = false,
  ): Promise<void> {
    const isWin = process.platform === 'win32';

    // 1. node_modules
    const sourceNodeModules = path.join(sourceRoot, 'node_modules');
    const targetNodeModules = path.join(worktreePath, 'node_modules');
    try {
      const stat = await fs.stat(sourceNodeModules);
      if (stat.isDirectory()) {
        try {
          await fs.symlink(
            sourceNodeModules,
            targetNodeModules,
            isWin ? 'junction' : 'dir',
          );
        } catch {
          // Ignore if link already exists or platform restricts
        }
      }
    } catch {
      // node_modules does not exist in root
    }

    // 2. .venv / venv
    for (const venvDir of ['.venv', 'venv']) {
      const sourceVenv = path.join(sourceRoot, venvDir);
      const targetVenv = path.join(worktreePath, venvDir);
      try {
        const stat = await fs.stat(sourceVenv);
        if (stat.isDirectory()) {
          try {
            await fs.symlink(
              sourceVenv,
              targetVenv,
              isWin ? 'junction' : 'dir',
            );
          } catch {
            // ignore
          }
        }
      } catch {
        // venv doesn't exist
      }
    }

    // 3. .env (skipped for unattended automation worktrees)
    if (!skipCopyEnv) {
      const sourceEnv = path.join(sourceRoot, '.env');
      const targetEnv = path.join(worktreePath, '.env');
      try {
        await fs.copyFile(sourceEnv, targetEnv);
      } catch {
        // .env doesn't exist
      }
    }
  }

  /**
   * Generate a bounded unified diff preview against HEAD (including untracked file notices).
   */
  public async getDiffPreview(workspaceRoot: string, maxChars = 4000): Promise<string> {
    const isGit = await this.isGitRepo(workspaceRoot);
    if (!isGit) {
      return '';
    }
    const diffRes = await this.runGit(
      ['-c', 'core.quotepath=false', 'diff', 'HEAD'],
      workspaceRoot,
      15000,
    );
    const sections: string[] = [];
    if (diffRes.exitCode === 0 && diffRes.stdout) {
      sections.push(diffRes.stdout);
    }
    const status = await this.getStatus(workspaceRoot);
    if (status.untracked.length > 0) {
      sections.push(
        status.untracked.map((f) => `+++ new untracked file: ${f}`).join('\n'),
      );
    }
    const combined = sections.join('\n\n').trim();
    if (combined.length <= maxChars) {
      return combined;
    }
    return `${combined.slice(0, maxChars)}\n... (diff preview truncated, total ${combined.length} chars)`;
  }

  /**
   * Copy uncommitted dirty tracked changes (including deletions) and untracked non-ignored files
   * from workspaceRoot into a 'share' mode worktree.
   */
  private async copyWorkingTreeState(sourceRoot: string, worktreePath: string): Promise<void> {
    const EXCLUDED_SEGMENTS = new Set([
      '.git',
      'node_modules',
      '.harni-worktrees',
      '.venv',
      'venv',
    ]);
    const isExcluded = (relPath: string): boolean => {
      const normalized = stripEdgeChars(relPath.replace(/\\/g, '/'), '/');
      if (!normalized) return true;
      return normalized.split('/').some((seg) => EXCLUDED_SEGMENTS.has(seg));
    };

    const copyRecursive = async (src: string, dest: string): Promise<void> => {
      const stat = await fs.lstat(src);
      if (stat.isDirectory()) {
        const name = path.basename(src);
        if (EXCLUDED_SEGMENTS.has(name)) return;
        await fs.mkdir(dest, { recursive: true });
        const entries = await fs.readdir(src, { withFileTypes: true });
        for (const entry of entries) {
          if (EXCLUDED_SEGMENTS.has(entry.name)) continue;
          await copyRecursive(path.join(src, entry.name), path.join(dest, entry.name));
        }
      } else if (stat.isSymbolicLink()) {
        await fs.mkdir(path.dirname(dest), { recursive: true });
        const target = await fs.readlink(src);
        await fs.rm(dest, { recursive: true, force: true }).catch(() => {});
        await fs.symlink(target, dest);
      } else {
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.copyFile(src, dest);
      }
    };

    let statusStdout = '';
    try {
      const res = await this.executeGit(
        ['status', '--porcelain=v1', '-z', '-uall'],
        {
          cwd: sourceRoot,
          timeout: 30000,
          windowsHide: true,
          maxBuffer: 20 * 1024 * 1024,
        },
      );
      statusStdout = res.stdout;
    } catch {
      return;
    }
    if (!statusStdout) {
      return;
    }

    const tokens = statusStdout.split('\0');
    for (let i = 0; i < tokens.length; i++) {
      const entry = tokens[i];
      if (!entry || entry.length < 4) continue;

      const x = entry[0]!;
      const y = entry[1]!;
      const relPath = entry.slice(3);

      let oldRelPath: string | undefined;
      if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
        oldRelPath = tokens[++i];
      }

      if ((x === 'R' || y === 'R') && oldRelPath && !isExcluded(oldRelPath)) {
        const oldDest = path.join(worktreePath, oldRelPath);
        await fs.rm(oldDest, { recursive: true, force: true }).catch(() => {});
      }

      if (isExcluded(relPath)) continue;

      const srcAbs = path.join(sourceRoot, relPath);
      const destAbs = path.join(worktreePath, relPath);
      const isDeleted = y === 'D' || (x === 'D' && y === ' ');

      if (isDeleted) {
        await fs.rm(destAbs, { recursive: true, force: true }).catch(() => {});
        continue;
      }

      try {
        await fs.lstat(srcAbs);
        await copyRecursive(srcAbs, destAbs);
      } catch {
        // Source no longer exists on disk -> treat as deleted in worktree
        await fs.rm(destAbs, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  /**
   * Merge isolated Worktree changes back into main workspace branch
   */
  public async mergeWorktree(
    workspaceRoot: string,
    sessionId: string,
    commitMessage?: string,
  ): Promise<{ success: boolean; message: string }> {
    return this.withMergeLock(workspaceRoot, async () => {
      const record = this.activeWorktrees.get(sessionId);
      if (!record) {
        return { success: false, message: `找不到 Session ${sessionId} 的活動 Worktree` };
      }

      const { worktreePath, branch } = record;

      try {
        // 1. In worktree: commit any uncommitted changes made by Agent
        const statusRes = await this.getStatus(worktreePath);
        if (statusRes.isDirty) {
          const addRes = await this.runGit(['add', '-A'], worktreePath, 120000);
          if (addRes.exitCode !== 0) {
            throw new Error(`暫存 Worktree 變更失敗: ${addRes.stderr || addRes.stdout}`);
          }
          const rawMsg = commitMessage || `harni: completed task in session ${sessionId}`;
          const msg = rawMsg.startsWith('-') ? `chore: ${rawMsg}` : rawMsg;
          const commitRes = await this.runGit(['commit', '-m', msg], worktreePath, 60000);
          if (
            commitRes.exitCode !== 0 &&
            !/nothing to commit/i.test(commitRes.stdout + commitRes.stderr)
          ) {
            throw new Error(`提交 Worktree 變更失敗: ${commitRes.stderr || commitRes.stdout}`);
          }
        }

        // 2. In main workspaceRoot: merge the worktree branch
        const mergeRes = await this.runGit(['merge', branch, '--no-edit'], workspaceRoot, 120000);
        if (mergeRes.exitCode !== 0) {
          await this.runGit(['merge', '--abort'], workspaceRoot, 30000).catch(() => {});
          throw new Error(`合併至主工作區失敗: ${mergeRes.stderr || mergeRes.stdout}`);
        }

        // 3. Clean up worktree and delete the temporary branch
        await this.cleanupWorktree(record);
        this.activeWorktrees.delete(sessionId);

        return {
          success: true,
          message: `已成功將 Worktree 分支 (${branch}) 合併至主工作區並完成清理！`,
        };
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return {
          success: false,
          message: `Worktree 合併失敗: ${errMsg}`,
        };
      }
    });
  }

  /**
   * Discard isolated Worktree without touching main workspace
   */
  public async discardWorktree(
    workspaceRoot: string,
    sessionId: string,
  ): Promise<{ success: boolean; message: string }> {
    const record = this.activeWorktrees.get(sessionId);
    if (!record) {
      // Check if worktree directory exists anyway
      const safeSessionId = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
      const worktreePath = path.join(workspaceRoot, '.harni-worktrees', safeSessionId);
      try {
        await this.runGit(['worktree', 'remove', '--force', worktreePath], workspaceRoot, 60000);
        await fs.rm(worktreePath, { recursive: true, force: true });
        await this.runGit(['worktree', 'prune'], workspaceRoot);
      } catch {
        // ignore
      }
      return { success: true, message: `已清理 Worktree` };
    }

    try {
      await this.cleanupWorktree(record);
      this.activeWorktrees.delete(sessionId);
      return {
        success: true,
        message: `已捨棄 Worktree 分支 (${record.branch})，主工作區保持不變。`,
      };
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        message: `捨棄 Worktree 失敗: ${errMsg}`,
      };
    }
  }

  /**
   * Helper to remove worktree and delete its branch
   */
  private async cleanupWorktree(record: ActiveWorktreeRecord): Promise<void> {
    const { workspaceRoot, worktreePath, branch } = record;

    // Remove symlinked node_modules/venv first if present
    for (const sub of ['node_modules', '.venv', 'venv']) {
      const p = path.join(worktreePath, sub);
      try {
        await fs.unlink(p);
      } catch {
        // ignore
      }
    }

    // Git worktree remove
    await this.runGit(['worktree', 'remove', '--force', worktreePath], workspaceRoot, 60000);
    try {
      await fs.rm(worktreePath, { recursive: true, force: true });
    } catch {
      // ignore
    }
    await this.runGit(['worktree', 'prune'], workspaceRoot);

    // Delete temporary branch
    await this.runGit(['branch', '-D', branch], workspaceRoot);
  }

  /**
   * Get active worktree info for a session
   */
  public getActiveWorktree(sessionId: string): WorktreeStatusInfo | null {
    const record = this.activeWorktrees.get(sessionId);
    if (!record) {
      return null;
    }
    return {
      sessionId,
      isWorktree: true,
      worktreePath: record.worktreePath,
      branch: record.branch,
    };
  }

  /**
   * List all active worktrees tracked by this service
   */
  public listActiveWorktrees(): WorktreeStatusInfo[] {
    return Array.from(this.activeWorktrees.values()).map((record) => ({
      sessionId: record.sessionId,
      isWorktree: true,
      worktreePath: record.worktreePath,
      branch: record.branch,
    }));
  }

  /**
   * Auto-commit dirty changes (if any), push branch to origin, and create a PR via gh CLI
   */
  public async createPullRequestFromWorktree(
    params: CreatePullRequestParams,
  ): Promise<CreatePullRequestResult> {
    const workspaceRoot = path.resolve(params.workspaceRoot);
    const isGit = await this.isGitRepo(workspaceRoot);
    if (!isGit) {
      return {
        success: false,
        message: '當前工作目錄不是 Git 儲存庫，無法建立 Pull Request',
      };
    }

    let branch = params.branch?.trim();
    if (!branch) {
      const revRes = await this.runGit(['rev-parse', '--abbrev-ref', 'HEAD'], workspaceRoot);
      branch = revRes.exitCode === 0 ? revRes.stdout.trim() : '';
    }

    if (!branch || branch === 'HEAD' || branch.startsWith('-')) {
      return {
        success: false,
        message: '無法取得有效的分支名稱（可能處於 Detached HEAD 狀態）',
      };
    }

    const baseBranch = params.baseBranch?.trim();
    if (baseBranch && baseBranch.startsWith('-')) {
      return {
        success: false,
        branch,
        message: '無效的基底分支名稱',
      };
    }

    // 1. Auto-commit any uncommitted changes in the worktree
    const status = await this.getStatus(workspaceRoot);
    if (status.isDirty) {
      const addRes = await this.runGit(['add', '-A'], workspaceRoot, 120000);
      if (addRes.exitCode !== 0) {
        return {
          success: false,
          branch,
          message: `暫存 Worktree 變更失敗: ${addRes.stderr || addRes.stdout}`,
        };
      }
      const rawCommitMessage = params.title?.trim() || `harni: changes from ${branch}`;
      const commitMessage = rawCommitMessage.startsWith('-')
        ? `chore: ${rawCommitMessage}`
        : rawCommitMessage;
      const commitRes = await this.runGit(['commit', '-m', commitMessage], workspaceRoot, 60000);
      if (
        commitRes.exitCode !== 0 &&
        !/nothing to commit/i.test(commitRes.stdout + commitRes.stderr)
      ) {
        return {
          success: false,
          branch,
          message: `提交 Worktree 變更失敗: ${commitRes.stderr || commitRes.stdout}`,
        };
      }
    }

    // 2. Verify origin remote exists before pushing
    const remoteRes = await this.runGit(['remote', 'get-url', 'origin'], workspaceRoot, 10000);
    if (remoteRes.exitCode !== 0 || !remoteRes.stdout) {
      return {
        success: false,
        branch,
        message: '尚未設定遠端 origin（請先設定 git remote add origin <url> 後再建立 PR）',
      };
    }

    // 3. Push branch to origin
    const pushRes = await this.runGit(['push', '-u', 'origin', branch], workspaceRoot, 120000);
    if (pushRes.exitCode !== 0) {
      return {
        success: false,
        branch,
        message: `推送分支 ${branch} 至 origin 失敗: ${pushRes.stderr || pushRes.stdout}`,
      };
    }

    // 4. Create Pull Request via gh CLI (using execFile array args; no shell interpolation)
    const prTitle = params.title?.trim() || `feat: ${branch}`;
    const prBody =
      params.body?.trim() || `Created from Harni isolated worktree branch \`${branch}\`.`;
    const ghArgs: string[] = ['pr', 'create', '--title', prTitle, '--body', prBody];
    if (baseBranch) {
      ghArgs.push('--base', baseBranch);
    }
    if (params.draft) {
      ghArgs.push('--draft');
    }

    try {
      const { stdout, stderr } = await this.executeGh(ghArgs, {
        cwd: workspaceRoot,
        timeout: 60000,
        windowsHide: true,
        maxBuffer: 10 * 1024 * 1024,
      });
      const combined = `${stdout}\n${stderr}`.trim();
      const urlMatch = combined.match(/https?:\/\/\S+/);
      const url = urlMatch ? urlMatch[0] : undefined;
      return {
        success: true,
        ...(url ? { url } : {}),
        branch,
        message: url
          ? `已成功建立 Pull Request: ${url}`
          : `已成功建立 Pull Request（分支: ${branch}）`,
      };
    } catch (err: unknown) {
      const error = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
      if (
        error.code === 'ENOENT' ||
        /ENOENT|not recognized|command not found/i.test(error.message || '')
      ) {
        return {
          success: false,
          missingGhCli: true,
          branch,
          message: `分支 ${branch} 已推送至 origin，但系統未安裝 GitHub CLI (gh)。請安裝 gh CLI 或手動至遠端儲存庫建立 Pull Request。`,
        };
      }
      const detail = (error.stderr || error.stdout || error.message || '').trim();
      return {
        success: false,
        branch,
        message: `建立 Pull Request 失敗: ${detail || '未知錯誤'}`,
      };
    }
  }

  /**
   * Get all checkpoints for a workspace
   */
  public getCheckpoints(workspaceRoot?: string): CheckpointInfo[] {
    const list: CheckpointInfo[] = [];
    for (const ckpt of this.checkpoints.values()) {
      if (
        !workspaceRoot ||
        path.resolve(ckpt.workspaceRoot) === path.resolve(workspaceRoot)
      ) {
        list.push(this.toCheckpointInfo(ckpt));
      }
    }
    return list.sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * Delete a specific Checkpoint and remove its Git reference
   */
  public async deleteCheckpoint(
    workspaceRoot: string,
    checkpointId: string,
  ): Promise<boolean> {
    const ckpt = this.checkpoints.get(checkpointId);
    if (!ckpt) return false;

    const isGit = await this.isGitRepo(workspaceRoot);
    if (isGit) {
      await this.runGit(
        ['update-ref', '-d', `refs/harni/checkpoints/${checkpointId}`],
        workspaceRoot,
      );
    }

    this.checkpoints.delete(checkpointId);
    return true;
  }

  /**
   * Prune checkpoints for a workspace according to LRU retention policy
   * Keeps only the newest `maxRetained` checkpoints and deletes older ones.
   */
  public async pruneCheckpoints(
    workspaceRoot: string,
    options?: { maxRetained?: number },
  ): Promise<number> {
    const maxRetained = options?.maxRetained ?? this.maxRetainedCheckpoints;
    const normalizedRoot = path.resolve(workspaceRoot);

    const workspaceCheckpoints = Array.from(this.checkpoints.values()).filter(
      (c) => path.resolve(c.workspaceRoot) === normalizedRoot,
    );

    if (workspaceCheckpoints.length <= maxRetained) {
      return 0;
    }

    // Sort descending by createdAt (newest first)
    workspaceCheckpoints.sort((a, b) => b.createdAt - a.createdAt);

    const staleCheckpoints = workspaceCheckpoints.slice(maxRetained);
    let deletedCount = 0;

    for (const ckpt of staleCheckpoints) {
      const ok = await this.deleteCheckpoint(workspaceRoot, ckpt.id);
      if (ok) deletedCount++;
    }

    return deletedCount;
  }

  /**
   * Scan and prune orphaned/stale harni/task-* worktree branches and unlinked directories
   */
  public async pruneStaleBranches(workspaceRoot: string): Promise<string[]> {
    const isGit = await this.isGitRepo(workspaceRoot);
    if (!isGit) return [];

    const prunedBranches: string[] = [];

    // 1. Prune git worktree administrative metadata
    await this.runGit(['worktree', 'prune'], workspaceRoot);

    // 2. Query all local branches matching harni/task-*
    const branchRes = await this.runGit(
      ['branch', '--list', 'harni/task-*'],
      workspaceRoot,
    );

    if (branchRes.exitCode === 0 && branchRes.stdout) {
      const branches = branchRes.stdout
        .split('\n')
        .map((b) => b.replace(/^\*?\s+/, '').trim())
        .filter((b) => b.startsWith('harni/task-'));

      const activeBranchSet = new Set(
        Array.from(this.activeWorktrees.values()).map((w) => w.branch),
      );

      const SAFE_WORKTREE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
      const worktreesBase = path.resolve(workspaceRoot, '.harni-worktrees');

      for (const branch of branches) {
        // If not in activeWorktrees, it is considered stale / orphaned!
        if (!activeBranchSet.has(branch)) {
          const sessionId = branch.replace(/^harni\/task-/, '').trim();
          const isSafeSegment =
            sessionId.length > 0 &&
            sessionId !== '.' &&
            sessionId !== '..' &&
            SAFE_WORKTREE_SEGMENT_RE.test(sessionId);

          if (isSafeSegment) {
            try {
              const worktreeDir = resolveSafePath(sessionId, worktreesBase);
              if (path.resolve(worktreeDir) !== worktreesBase) {
                await this.runGit(['worktree', 'remove', '--force', worktreeDir], workspaceRoot, 10000);
                await fs.rm(worktreeDir, { recursive: true, force: true });
              }
            } catch {
              // ignore
            }
          }

          const delRes = await this.runGit(['branch', '-D', branch], workspaceRoot);
          if (delRes.exitCode === 0) {
            prunedBranches.push(branch);
          }
        }
      }
    }

    // 3. Clean up any empty/unregistered directories in .harni-worktrees
    try {
      const worktreesDir = path.join(workspaceRoot, '.harni-worktrees');
      const entries = await fs.readdir(worktreesDir, { withFileTypes: true });
      const activePaths = new Set(
        Array.from(this.activeWorktrees.values()).map((w) => path.resolve(w.worktreePath)),
      );
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const fullPath = path.resolve(worktreesDir, entry.name);
          if (!activePaths.has(fullPath)) {
            try {
              await fs.rm(fullPath, { recursive: true, force: true });
            } catch {
              // ignore
            }
          }
        }
      }
    } catch {
      // .harni-worktrees does not exist, ignore
    }

    await this.runGit(['worktree', 'prune'], workspaceRoot);
    return prunedBranches;
  }

  /**
   * Delete all checkpoints and discard any worktree/branch for a specific session
   */
  public async deleteSessionCheckpoints(
    workspaceRoot: string,
    sessionId: string,
  ): Promise<{ deletedCheckpoints: number; deletedBranches: string[] }> {
    const isGit = await this.isGitRepo(workspaceRoot);
    let deletedCheckpoints = 0;
    const deletedBranches: string[] = [];

    // 1. Delete all checkpoints matching this sessionId
    const sessionCkpts = Array.from(this.checkpoints.values()).filter(
      (c) => c.sessionId === sessionId,
    );

    for (const ckpt of sessionCkpts) {
      if (isGit) {
        await this.runGit(
          ['update-ref', '-d', `refs/harni/checkpoints/${ckpt.id}`],
          workspaceRoot,
        );
      }
      this.checkpoints.delete(ckpt.id);
      deletedCheckpoints++;
    }

    // 2. Discard active worktree if present
    if (this.activeWorktrees.has(sessionId)) {
      await this.discardWorktree(workspaceRoot, sessionId);
      const safeSessionId = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
      deletedBranches.push(`harni/task-${safeSessionId}`);
    } else if (isGit) {
      // Also check if an orphaned branch exists for this session
      const safeSessionId = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
      const branch = `harni/task-${safeSessionId}`;
      const branchRes = await this.runGit(['branch', '--list', branch], workspaceRoot);
      if (branchRes.exitCode === 0 && branchRes.stdout.includes(branch)) {
        const worktreeDir = path.join(workspaceRoot, '.harni-worktrees', safeSessionId);
        try {
          await this.runGit(['worktree', 'remove', '--force', worktreeDir], workspaceRoot, 10000);
          await fs.rm(worktreeDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
        await this.runGit(['branch', '-D', branch], workspaceRoot);
        deletedBranches.push(branch);
      }
    }

    if (isGit) {
      await this.runGit(['worktree', 'prune'], workspaceRoot);
    }

    return { deletedCheckpoints, deletedBranches };
  }

  /**
   * Convert internal record to external info
   */
  private toCheckpointInfo(record: CheckpointRecord): CheckpointInfo {
    return {
      id: record.id,
      sessionId: record.sessionId,
      taskId: record.taskId,
      createdAt: record.createdAt,
      description: record.description,
      commitHash: record.commitHash,
      isWorktree: record.isWorktree,
      worktreeBranch: record.worktreeBranch,
      worktreePath: record.worktreePath,
      filesCount: record.filesCount,
      filesModified: record.filesModified,
      stashRef: record.stashRef,
    };
  }
}

