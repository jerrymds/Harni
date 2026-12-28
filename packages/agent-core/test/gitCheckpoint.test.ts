import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as os from 'node:os';
import {
  AgentCoreEngine,
  GitCheckpointService,
  MockProvider,
} from '../src/index.js';

const execFileAsync = promisify(execFile);

describe('GitCheckpointService & Worktree Unit Tests', () => {
  const testRoot = path.join(os.tmpdir(), `harni_test_checkpoints_${Date.now()}`);
  const gitRepoDir = path.join(testRoot, 'test_repo');
  const nonGitDir = path.join(testRoot, 'non_git');
  let service: GitCheckpointService;

  beforeAll(async () => {
    service = new GitCheckpointService();
    await fs.mkdir(testRoot, { recursive: true });
    await fs.mkdir(nonGitDir, { recursive: true });
    await fs.mkdir(gitRepoDir, { recursive: true });

    // Initialize real git repo for testing
    await execFileAsync('git', ['init'], { cwd: gitRepoDir });
    await execFileAsync('git', ['config', 'user.email', 'harni-test@example.com'], { cwd: gitRepoDir });
    await execFileAsync('git', ['config', 'user.name', 'Harni Test'], { cwd: gitRepoDir });

    // Create initial commit
    await fs.writeFile(path.join(gitRepoDir, 'hello.txt'), 'version 1', 'utf-8');
    await execFileAsync('git', ['add', 'hello.txt'], { cwd: gitRepoDir });
    await execFileAsync('git', ['commit', '-m', 'Initial commit'], { cwd: gitRepoDir });
  });

  afterAll(async () => {
    // Cleanup any worktrees before removing directory
    try {
      await execFileAsync('git', ['worktree', 'prune'], { cwd: gitRepoDir });
    } catch {
      // ignore
    }
    await fs.rm(testRoot, { recursive: true, force: true });
  });

  it('correctly detects git vs non-git directories', async () => {
    const isGit = await service.isGitRepo(gitRepoDir);
    const isNonGit = await service.isGitRepo(nonGitDir);

    expect(isGit).toBe(true);
    expect(isNonGit).toBe(false);
  });

  it('retrieves head commit and branch name', async () => {
    const commit = await service.getHeadCommit(gitRepoDir);
    expect(commit).toMatch(/^[0-9a-f]{40}$/);

    const branch = await service.getCurrentBranch(gitRepoDir);
    expect(typeof branch).toBe('string');
    expect(branch.length).toBeGreaterThan(0);
  });

  it('detects clean vs dirty working tree', async () => {
    const cleanStatus = await service.getStatus(gitRepoDir);
    expect(cleanStatus.isDirty).toBe(false);

    // Modify a file
    await fs.writeFile(path.join(gitRepoDir, 'hello.txt'), 'version 1 modified', 'utf-8');
    const dirtyStatus = await service.getStatus(gitRepoDir);
    expect(dirtyStatus.isDirty).toBe(true);
    expect(dirtyStatus.files.length).toBeGreaterThan(0);

    // Restore to clean
    await execFileAsync('git', ['checkout', '--', 'hello.txt'], { cwd: gitRepoDir });
  });

  it('creates checkpoint and rolls back changes accurately (One-Click Revert)', async () => {
    // 1. Create a checkpoint at clean state
    const ckpt = await service.createCheckpoint(gitRepoDir, {
      sessionId: 'sess_revert_test',
      description: 'Pre-task state',
    });

    expect(ckpt.id).toMatch(/^ckpt_sess_revert_test_/);
    expect(ckpt.commitHash).toMatch(/^[0-9a-f]{40}$/);

    // 2. Modify existing file and create new untracked file
    await fs.writeFile(path.join(gitRepoDir, 'hello.txt'), 'version corrupted by agent', 'utf-8');
    const unwantedFile = path.join(gitRepoDir, 'agent_temp.ts');
    await fs.writeFile(unwantedFile, 'console.log("bad");', 'utf-8');

    const dirtyCheck = await service.getStatus(gitRepoDir);
    expect(dirtyCheck.isDirty).toBe(true);

    // 3. Rollback to checkpoint
    const rollbackRes = await service.rollbackCheckpoint(gitRepoDir, ckpt.id);
    expect(rollbackRes.success).toBe(true);

    // 4. Verify original content restored and new file removed
    const restoredContent = await fs.readFile(path.join(gitRepoDir, 'hello.txt'), 'utf-8');
    expect(restoredContent).toBe('version 1');

    let unwantedExists = true;
    try {
      await fs.access(unwantedFile);
    } catch {
      unwantedExists = false;
    }
    expect(unwantedExists).toBe(false);

    const finalStatus = await service.getStatus(gitRepoDir);
    expect(finalStatus.isDirty).toBe(false);
  });

  it('manages isolated Git Worktree lifecycle (create, isolate, merge)', async () => {
    const sessionId = 'session_wt_1';

    // Create worktree
    const { worktreePath, branch } = await service.createWorktree(gitRepoDir, sessionId);
    expect(branch).toBe(`harni/task-${sessionId}`);

    // Verify worktree directory exists and is a git worktree
    const stat = await fs.stat(worktreePath);
    expect(stat.isDirectory()).toBe(true);

    const activeInfo = service.getActiveWorktree(sessionId);
    expect(activeInfo).not.toBeNull();
    expect(activeInfo?.branch).toBe(branch);

    // Agent modifies file inside worktree
    const wtFile = path.join(worktreePath, 'feature.txt');
    await fs.writeFile(wtFile, 'new feature in worktree', 'utf-8');

    // Main workspace should NOT have feature.txt yet (isolation verified!)
    let mainHasFeature = true;
    try {
      await fs.access(path.join(gitRepoDir, 'feature.txt'));
    } catch {
      mainHasFeature = false;
    }
    expect(mainHasFeature).toBe(false);

    // Merge worktree back to main workspace
    const mergeRes = await service.mergeWorktree(gitRepoDir, sessionId, 'feat: add feature from worktree');
    expect(mergeRes.success).toBe(true);

    // Main workspace now has feature.txt!
    const mergedContent = await fs.readFile(path.join(gitRepoDir, 'feature.txt'), 'utf-8');
    expect(mergedContent).toBe('new feature in worktree');

    // Worktree should be cleaned up
    expect(service.getActiveWorktree(sessionId)).toBeNull();
  }, 15000);

  it('discards isolated Git Worktree cleanly without affecting main workspace', async () => {
    const sessionId = 'session_wt_discard';

    // Create worktree
    const { worktreePath } = await service.createWorktree(gitRepoDir, sessionId);

    // Make an unwanted change inside worktree
    await fs.writeFile(path.join(worktreePath, 'hello.txt'), 'broken in worktree', 'utf-8');

    // Discard worktree
    const discardRes = await service.discardWorktree(gitRepoDir, sessionId);
    expect(discardRes.success).toBe(true);

    // Main workspace is 100% clean and intact
    const mainContent = await fs.readFile(path.join(gitRepoDir, 'hello.txt'), 'utf-8');
    expect(mainContent).toBe('version 1');
  });

  it('integrates seamlessly with AgentCoreEngine', async () => {
    const engine = new AgentCoreEngine({
      workspaceRoot: gitRepoDir,
      gitCheckpointEnabled: true,
      worktreeIsolationEnabled: false,
    });

    const mock = new MockProvider();
    mock.setScript([{ text: 'I am analyzing the repository without modifying files.' }]);

    let checkpointCreatedEmitted = false;
    engine.on('checkpoint:created', (payload) => {
      if (payload.sessionId === 'session_engine_test') {
        checkpointCreatedEmitted = true;
      }
    });

    await engine.startTask('Analyze project', {
      sessionId: 'session_engine_test',
      customProvider: mock,
    });

    expect(checkpointCreatedEmitted).toBe(true);

    const checkpoints = engine.getCheckpoints(gitRepoDir);
    expect(checkpoints.length).toBeGreaterThan(0);

    // Test rollback through engine
    const rollbackRes = await engine.rollbackCheckpoint('session_engine_test');
    expect(rollbackRes.success).toBe(true);

    await engine.dispose();
  });

  it('formats timeout notice in stderr when runGit times out', async () => {
    const timeoutError = Object.assign(new Error('Command timed out: git status'), {
      killed: true,
      signal: 'SIGTERM',
      code: 'ETIMEDOUT',
      stderr: 'fatal: timeout occurred',
    });
    vi.spyOn(service, 'executeGit').mockRejectedValueOnce(timeoutError);

    const res = await service.runGit(['status'], gitRepoDir, 10000);
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain('Git 命令執行逾時已強制終止: 超過 10 秒');
    expect(res.stderr).toContain('fatal: timeout occurred');
  });

  it('createWorktree cleans up directory and branch when creation fails', async () => {
    const failSessionId = 'session_fail_cleanup';
    await expect(
      service.createWorktree(gitRepoDir, failSessionId, 'invalid-nonexistent-ref'),
    ).rejects.toThrow('Git worktree add 失敗');

    const worktreePath = path.join(gitRepoDir, '.harni-worktrees', failSessionId);
    let exists = false;
    try {
      await fs.access(worktreePath);
      exists = true;
    } catch {
      exists = false;
    }
    expect(exists).toBe(false);
  });

  it('prunes old checkpoints when exceeding maxRetained limit', async () => {
    service.maxRetainedCheckpoints = 2;

    // Create 3 checkpoints
    await service.createCheckpoint(gitRepoDir, { sessionId: 's1', description: 'ckpt 1' });
    await new Promise((r) => setTimeout(r, 10));
    await service.createCheckpoint(gitRepoDir, { sessionId: 's2', description: 'ckpt 2' });
    await new Promise((r) => setTimeout(r, 10));
    const ckpt3 = await service.createCheckpoint(gitRepoDir, { sessionId: 's3', description: 'ckpt 3' });

    const currentCheckpoints = service.getCheckpoints(gitRepoDir);
    // Should have pruned and kept only the 2 newest
    expect(currentCheckpoints.length).toBe(2);
    expect(currentCheckpoints[0].id).toBe(ckpt3.id);
  });

  it('scans and prunes orphaned harni/task-* branches', async () => {
    // Create an orphaned branch manually
    const orphanBranch = 'harni/task-orphan_test_session';
    await execFileAsync('git', ['branch', orphanBranch], { cwd: gitRepoDir });

    const checkBefore = await execFileAsync('git', ['branch', '--list', orphanBranch], { cwd: gitRepoDir });
    expect(checkBefore.stdout).toContain(orphanBranch);

    // Call pruneStaleBranches
    const pruned = await service.pruneStaleBranches(gitRepoDir);
    expect(pruned).toContain(orphanBranch);

    const checkAfter = await execFileAsync('git', ['branch', '--list', orphanBranch], { cwd: gitRepoDir });
    expect(checkAfter.stdout).not.toContain(orphanBranch);
  });

  it('deletes all session git artifacts and branches via deleteSessionCheckpoints', async () => {
    const targetSession = 'session_to_delete';
    const safeSession = targetSession.replace(/[^a-zA-Z0-9_-]/g, '_');
    const branchName = `harni/task-${safeSession}`;

    await service.createCheckpoint(gitRepoDir, { sessionId: targetSession, description: 'session ckpt' });
    await execFileAsync('git', ['branch', branchName], { cwd: gitRepoDir });

    expect(service.getCheckpoints(gitRepoDir).some((c) => c.sessionId === targetSession)).toBe(true);

    const res = await service.deleteSessionCheckpoints(gitRepoDir, targetSession);
    expect(res.deletedCheckpoints).toBeGreaterThan(0);
    expect(res.deletedBranches).toContain(branchName);

    expect(service.getCheckpoints(gitRepoDir).some((c) => c.sessionId === targetSession)).toBe(false);
  });

  it('lists branches correctly and filters internal task branches', async () => {
    // Non-git directory check
    const nonGitRes = await service.listBranches(nonGitDir);
    expect(nonGitRes.isGitRepo).toBe(false);
    expect(nonGitRes.branches).toEqual([]);

    // Create a regular branch and an internal harni/task-* branch
    await execFileAsync('git', ['branch', 'feature/test-branch'], { cwd: gitRepoDir });
    await execFileAsync('git', ['branch', 'harni/task-temp-work'], { cwd: gitRepoDir });

    const res = await service.listBranches(gitRepoDir);
    expect(res.isGitRepo).toBe(true);
    expect(res.currentBranch).toBeTruthy();

    const branchNames = res.branches.map((b) => b.name);
    expect(branchNames).toContain('feature/test-branch');
    // harni/task-temp-work must be filtered out because it is not current
    expect(branchNames).not.toContain('harni/task-temp-work');

    const currentBranchObj = res.branches.find((b) => b.current);
    expect(currentBranchObj).toBeDefined();
    expect(currentBranchObj?.name).toBe(res.currentBranch);
    expect(res.branches[0].current).toBe(true); // current is sorted first

    // Clean up created branch
    await execFileAsync('git', ['branch', '-D', 'feature/test-branch'], { cwd: gitRepoDir });
    await execFileAsync('git', ['branch', '-D', 'harni/task-temp-work'], { cwd: gitRepoDir });
  });

  it('switches and creates branches with validation', async () => {
    const originalBranch = await service.getCurrentBranch(gitRepoDir);

    // Non-git directory check
    const nonGitRes = await service.switchBranch(nonGitDir, 'main');
    expect(nonGitRes.success).toBe(false);
    expect(nonGitRes.message).toContain('不是 Git 儲存庫');

    // Invalid branch names
    const invalidNames = ['-invalid', 'invalid..name', 'invalid name', 'invalid:name', 'invalid?name'];
    for (const badName of invalidNames) {
      const badRes = await service.switchBranch(gitRepoDir, badName);
      expect(badRes.success).toBe(false);
      expect(badRes.message).toBe('無效的分支名稱');
    }

    // Create and switch to new branch
    const newBranch = 'feature/new-switch-test';
    const createRes = await service.switchBranch(gitRepoDir, newBranch, { create: true });
    expect(createRes.success).toBe(true);
    expect(createRes.currentBranch).toBe(newBranch);
    expect(await service.getCurrentBranch(gitRepoDir)).toBe(newBranch);

    // Switch back to original branch
    const switchBackRes = await service.switchBranch(gitRepoDir, originalBranch);
    expect(switchBackRes.success).toBe(true);
    expect(switchBackRes.currentBranch).toBe(originalBranch);
    expect(await service.getCurrentBranch(gitRepoDir)).toBe(originalBranch);

    // Switching to already current branch succeeds as a no-op
    const noopRes = await service.switchBranch(gitRepoDir, originalBranch);
    expect(noopRes.success).toBe(true);
    expect(noopRes.message).toContain('已在分支');

    // Clean up created branch
    await execFileAsync('git', ['branch', '-D', newBranch], { cwd: gitRepoDir });
  });

  it('preserves worktree and aborts cleanly when mergeWorktree hits add, commit, or merge conflict failures', async () => {
    // 1. Add failure keeps worktree and branch
    const sessAddFail = 'session_wt_add_fail';
    const wtAddFail = await service.createWorktree(gitRepoDir, sessAddFail);
    await fs.writeFile(path.join(wtAddFail.worktreePath, 'add_fail.txt'), 'change', 'utf-8');

    const origRunGit = service.runGit.bind(service);
    const spyAddFail = vi.spyOn(service, 'runGit').mockImplementation(async (args, cwd, timeout) => {
      if (args[0] === 'add' && cwd === wtAddFail.worktreePath) {
        return { stdout: '', stderr: 'fatal: add failed', exitCode: 128 };
      }
      return origRunGit(args, cwd, timeout);
    });

    const addFailRes = await service.mergeWorktree(gitRepoDir, sessAddFail);
    spyAddFail.mockRestore();
    expect(addFailRes.success).toBe(false);
    expect(addFailRes.message).toContain('暫存 Worktree 變更失敗');
    expect(service.getActiveWorktree(sessAddFail)).not.toBeNull();
    await service.discardWorktree(gitRepoDir, sessAddFail);

    // 2. Commit failure (non-"nothing to commit") keeps worktree and branch
    const sessCommitFail = 'session_wt_commit_fail';
    const wtCommitFail = await service.createWorktree(gitRepoDir, sessCommitFail);
    await fs.writeFile(path.join(wtCommitFail.worktreePath, 'commit_fail.txt'), 'change', 'utf-8');

    const spyCommitFail = vi
      .spyOn(service, 'runGit')
      .mockImplementation(async (args, cwd, timeout) => {
        if (args[0] === 'commit' && cwd === wtCommitFail.worktreePath) {
          return { stdout: '', stderr: 'error: pre-commit hook failed', exitCode: 1 };
        }
        return origRunGit(args, cwd, timeout);
      });

    const commitFailRes = await service.mergeWorktree(gitRepoDir, sessCommitFail);
    spyCommitFail.mockRestore();
    expect(commitFailRes.success).toBe(false);
    expect(commitFailRes.message).toContain('提交 Worktree 變更失敗');
    expect(service.getActiveWorktree(sessCommitFail)).not.toBeNull();
    await service.discardWorktree(gitRepoDir, sessCommitFail);

    // 3. Real merge conflict aborts merge in main repo and preserves worktree & branch
    const sessConflict = 'session_wt_conflict';
    const wtConflict = await service.createWorktree(gitRepoDir, sessConflict);

    // Modify hello.txt differently in worktree and main workspace
    await fs.writeFile(path.join(wtConflict.worktreePath, 'hello.txt'), 'worktree change', 'utf-8');
    await fs.writeFile(path.join(gitRepoDir, 'hello.txt'), 'main branch change', 'utf-8');
    await execFileAsync('git', ['add', 'hello.txt'], { cwd: gitRepoDir });
    await execFileAsync('git', ['commit', '-m', 'main conflicting edit'], { cwd: gitRepoDir });

    const conflictRes = await service.mergeWorktree(gitRepoDir, sessConflict);
    expect(conflictRes.success).toBe(false);
    expect(conflictRes.message).toContain('合併至主工作區失敗');

    // Main repo must NOT remain in MERGING state (merge --abort ran)
    const mergeHeadExists = await fs
      .access(path.join(gitRepoDir, '.git', 'MERGE_HEAD'))
      .then(() => true)
      .catch(() => false);
    expect(mergeHeadExists).toBe(false);
    const mainStatusAfterConflict = await service.getStatus(gitRepoDir);
    expect(mainStatusAfterConflict.isDirty).toBe(false);

    // Worktree & branch must be preserved
    expect(service.getActiveWorktree(sessConflict)).not.toBeNull();
    const wtExists = await fs
      .access(wtConflict.worktreePath)
      .then(() => true)
      .catch(() => false);
    expect(wtExists).toBe(true);
    const branchCheck = await execFileAsync('git', ['branch', '--list', wtConflict.branch], {
      cwd: gitRepoDir,
    });
    expect(branchCheck.stdout).toContain(wtConflict.branch);

    // Cleanup conflict worktree and restore hello.txt
    await service.discardWorktree(gitRepoDir, sessConflict);
    await fs.writeFile(path.join(gitRepoDir, 'hello.txt'), 'version 1', 'utf-8');
    await execFileAsync('git', ['add', 'hello.txt'], { cwd: gitRepoDir });
    await execFileAsync('git', ['commit', '-m', 'restore hello.txt'], { cwd: gitRepoDir });
  }, 20000);

  it('serializes concurrent mergeWorktree calls on the same workspaceRoot via mergeLocks', async () => {
    const sess1 = 'session_wt_concurrent_1';
    const sess2 = 'session_wt_concurrent_2';

    const wt1 = await service.createWorktree(gitRepoDir, sess1);
    const wt2 = await service.createWorktree(gitRepoDir, sess2);

    await fs.writeFile(path.join(wt1.worktreePath, 'concurrent_1.txt'), 'from wt 1', 'utf-8');
    await fs.writeFile(path.join(wt2.worktreePath, 'concurrent_2.txt'), 'from wt 2', 'utf-8');

    const mergeOrder: string[] = [];
    let activeMerges = 0;
    let maxConcurrentMerges = 0;

    const origRunGit = service.runGit.bind(service);
    const spyMergeOrder = vi
      .spyOn(service, 'runGit')
      .mockImplementation(async (args, cwd, timeout) => {
        if (args[0] === 'merge' && args[1] !== '--abort') {
          activeMerges++;
          maxConcurrentMerges = Math.max(maxConcurrentMerges, activeMerges);
          mergeOrder.push(`start:${args[1]}`);
          await new Promise((r) => setTimeout(r, 40));
          const res = await origRunGit(args, cwd, timeout);
          mergeOrder.push(`end:${args[1]}`);
          activeMerges--;
          return res;
        }
        return origRunGit(args, cwd, timeout);
      });

    const [res1, res2] = await Promise.all([
      service.mergeWorktree(gitRepoDir, sess1),
      service.mergeWorktree(gitRepoDir, sess2),
    ]);
    spyMergeOrder.mockRestore();

    expect(res1.success).toBe(true);
    expect(res2.success).toBe(true);
    expect(maxConcurrentMerges).toBe(1);
    expect(mergeOrder).toEqual([
      `start:${wt1.branch}`,
      `end:${wt1.branch}`,
      `start:${wt2.branch}`,
      `end:${wt2.branch}`,
    ]);

    expect(await fs.readFile(path.join(gitRepoDir, 'concurrent_1.txt'), 'utf-8')).toBe('from wt 1');
    expect(await fs.readFile(path.join(gitRepoDir, 'concurrent_2.txt'), 'utf-8')).toBe('from wt 2');
  }, 20000);

  it('lists working tree changes, reads file diffs, reverts single files, and blocks path traversal', async () => {
    // 1. Non-git directory returns isGitRepo: false
    const nonGitChanges = await service.getWorkingTreeChanges(nonGitDir);
    expect(nonGitChanges).toEqual({
      isGitRepo: false,
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
    });

    // 2. Clean repo returns empty files
    const cleanChanges = await service.getWorkingTreeChanges(gitRepoDir);
    expect(cleanChanges.isGitRepo).toBe(true);
    expect(cleanChanges.files).toEqual([]);
    expect(cleanChanges.totalAdditions).toBe(0);
    expect(cleanChanges.totalDeletions).toBe(0);

    // 3. Create modified, staged added, and untracked changes
    // Note: modifying hello.txt first ensures line 1 of `git status --porcelain=v1` starts with a leading space (` M hello.txt`)
    await fs.writeFile(path.join(gitRepoDir, 'hello.txt'), 'version 1\nline 2 added\n', 'utf-8');
    await fs.writeFile(path.join(gitRepoDir, 'staged_new.ts'), 'export const x = 1;\nexport const y = 2;\n', 'utf-8');
    await execFileAsync('git', ['add', 'staged_new.ts'], { cwd: gitRepoDir });
    await fs.writeFile(path.join(gitRepoDir, 'untracked_note.txt'), 'note 1\nnote 2\nnote 3\n', 'utf-8');

    const changes = await service.getWorkingTreeChanges(gitRepoDir);
    expect(changes.isGitRepo).toBe(true);
    expect(changes.files.length).toBe(3);

    const helloItem = changes.files.find((f) => f.path === 'hello.txt');
    const stagedItem = changes.files.find((f) => f.path === 'staged_new.ts');
    const untrackedItem = changes.files.find((f) => f.path === 'untracked_note.txt');

    expect(helloItem).toBeDefined();
    expect(helloItem?.status).toBe('modified');
    expect(helloItem?.additions).toBeGreaterThanOrEqual(1);

    expect(stagedItem).toBeDefined();
    expect(stagedItem?.status).toBe('added');
    expect(stagedItem?.additions).toBe(2);

    expect(untrackedItem).toBeDefined();
    expect(untrackedItem?.status).toBe('untracked');
    expect(untrackedItem?.additions).toBe(3);
    expect(untrackedItem?.deletions).toBe(0);

    expect(changes.totalAdditions).toBe(
      (helloItem?.additions ?? 0) + (stagedItem?.additions ?? 0) + (untrackedItem?.additions ?? 0),
    );

    // 4. getFileDiffContents for modified and untracked files
    const modifiedDiff = await service.getFileDiffContents(gitRepoDir, 'hello.txt');
    expect(modifiedDiff.path).toBe('hello.txt');
    expect(modifiedDiff.originalContent).toBe('version 1');
    expect(modifiedDiff.newContent).toBe('version 1\nline 2 added\n');
    expect(modifiedDiff.isNewFile).toBeUndefined();

    const untrackedDiff = await service.getFileDiffContents(gitRepoDir, 'untracked_note.txt');
    expect(untrackedDiff.path).toBe('untracked_note.txt');
    expect(untrackedDiff.originalContent).toBe('');
    expect(untrackedDiff.newContent).toBe('note 1\nnote 2\nnote 3\n');
    expect(untrackedDiff.isNewFile).toBe(true);

    // 5. Path traversal rejection on getFileDiffContents and revertSingleFile
    await expect(service.getFileDiffContents(gitRepoDir, '../outside.txt')).rejects.toThrow(
      /Path traversal denied/i,
    );
    await expect(service.revertSingleFile(gitRepoDir, '../../etc/passwd')).rejects.toThrow(
      /Path traversal denied/i,
    );

    // 6. Revert tracked modified file
    const revertHello = await service.revertSingleFile(gitRepoDir, 'hello.txt');
    expect(revertHello.success).toBe(true);
    expect(revertHello.path).toBe('hello.txt');
    expect(await fs.readFile(path.join(gitRepoDir, 'hello.txt'), 'utf-8')).toBe('version 1');

    // 7. Revert staged new file
    const revertStaged = await service.revertSingleFile(gitRepoDir, 'staged_new.ts');
    expect(revertStaged.success).toBe(true);
    await expect(fs.access(path.join(gitRepoDir, 'staged_new.ts'))).rejects.toThrow();

    // 8. Revert untracked file (and idempotent when already deleted)
    const revertUntracked = await service.revertSingleFile(gitRepoDir, 'untracked_note.txt');
    expect(revertUntracked.success).toBe(true);
    await expect(fs.access(path.join(gitRepoDir, 'untracked_note.txt'))).rejects.toThrow();
    const revertMissing = await service.revertSingleFile(gitRepoDir, 'untracked_note.txt');
    expect(revertMissing.success).toBe(true);

    // 9. Deleted tracked file diff & revert
    await fs.unlink(path.join(gitRepoDir, 'concurrent_1.txt'));
    const deletedDiff = await service.getFileDiffContents(gitRepoDir, 'concurrent_1.txt');
    expect(deletedDiff.originalContent).toBe('from wt 1');
    expect(deletedDiff.newContent).toBe('');
    expect(deletedDiff.isDeleted).toBe(true);

    const revertDeleted = await service.revertSingleFile(gitRepoDir, 'concurrent_1.txt');
    expect(revertDeleted.success).toBe(true);
    expect(await fs.readFile(path.join(gitRepoDir, 'concurrent_1.txt'), 'utf-8')).toBe('from wt 1');

    // 10. Verify AgentCoreEngine delegation methods
    const engine = new AgentCoreEngine({
      workspaceRoot: gitRepoDir,
      gitCheckpointEnabled: false,
    });
    await fs.writeFile(path.join(gitRepoDir, 'engine_probe.txt'), 'probe', 'utf-8');
    const engineChanges = await engine.getWorkingTreeChanges();
    expect(engineChanges.files.some((f) => f.path === 'engine_probe.txt')).toBe(true);
    const engineDiff = await engine.getFileDiffContents('engine_probe.txt');
    expect(engineDiff.newContent).toBe('probe');
    const engineRevert = await engine.revertSingleFile('engine_probe.txt');
    expect(engineRevert.success).toBe(true);
    await engine.dispose();
  });

  it('handles non-ASCII / Chinese filenames cleanly in getWorkingTreeChanges, getFileDiffContents, and revertSingleFile', async () => {
    const trackedChineseFile = '設計文件.md';
    const untrackedChineseFile = '未追蹤筆記.md';

    // Commit trackedChineseFile first so both `status` and `diff --numstat HEAD` are exercised
    await fs.writeFile(path.join(gitRepoDir, trackedChineseFile), '# 初始設計\n第一行\n', 'utf-8');
    await execFileAsync('git', ['add', trackedChineseFile], { cwd: gitRepoDir });
    await execFileAsync('git', ['commit', '-m', 'Add Chinese filename'], { cwd: gitRepoDir });

    // Modify tracked file and create untracked Chinese file
    await fs.writeFile(
      path.join(gitRepoDir, trackedChineseFile),
      '# 初始設計\n第一行\n新增第二行\n',
      'utf-8',
    );
    await fs.writeFile(path.join(gitRepoDir, untrackedChineseFile), '筆記一\n筆記二\n', 'utf-8');

    const changes = await service.getWorkingTreeChanges(gitRepoDir);
    expect(changes.isGitRepo).toBe(true);
    const trackedEntry = changes.files.find((f) => f.path === trackedChineseFile);
    const untrackedEntry = changes.files.find((f) => f.path === untrackedChineseFile);

    expect(trackedEntry).toBeDefined();
    expect(trackedEntry?.status).toBe('modified');
    expect(trackedEntry?.additions).toBe(1);

    expect(untrackedEntry).toBeDefined();
    expect(untrackedEntry?.status).toBe('untracked');
    expect(untrackedEntry?.additions).toBe(2);

    // Readable via getFileDiffContents
    const trackedDiff = await service.getFileDiffContents(gitRepoDir, trackedChineseFile);
    expect(trackedDiff.path).toBe(trackedChineseFile);
    expect(trackedDiff.originalContent).toBe('# 初始設計\n第一行\n');
    expect(trackedDiff.newContent).toBe('# 初始設計\n第一行\n新增第二行\n');

    const untrackedDiff = await service.getFileDiffContents(gitRepoDir, untrackedChineseFile);
    expect(untrackedDiff.path).toBe(untrackedChineseFile);
    expect(untrackedDiff.originalContent).toBe('');
    expect(untrackedDiff.newContent).toBe('筆記一\n筆記二\n');
    expect(untrackedDiff.isNewFile).toBe(true);

    // Revertable via revertSingleFile
    const revertTracked = await service.revertSingleFile(gitRepoDir, trackedChineseFile);
    expect(revertTracked.success).toBe(true);
    const revertedTrackedContent = await fs.readFile(
      path.join(gitRepoDir, trackedChineseFile),
      'utf-8',
    );
    expect(revertedTrackedContent.replace(/\r\n/g, '\n')).toBe('# 初始設計\n第一行\n');

    const revertUntracked = await service.revertSingleFile(gitRepoDir, untrackedChineseFile);
    expect(revertUntracked.success).toBe(true);
    await expect(fs.access(path.join(gitRepoDir, untrackedChineseFile))).rejects.toThrow();

    // Clean up committed test file
    await execFileAsync('git', ['rm', trackedChineseFile], { cwd: gitRepoDir });
    await execFileAsync('git', ['commit', '-m', 'Cleanup Chinese filename test'], {
      cwd: gitRepoDir,
    });
  });

  it('lists active worktrees and handles createPullRequestFromWorktree (no remote, ENOENT gh, and success)', async () => {
    const { worktreePath, branch } = await service.createWorktree(gitRepoDir, 'pr-sess-1');
    const active = service.listActiveWorktrees();
    expect(active.some((w) => w.sessionId === 'pr-sess-1' && w.branch === branch)).toBe(true);

    // Dirty file in worktree should be auto-committed before checking remote
    await fs.writeFile(path.join(worktreePath, 'pr_feature.ts'), 'export const pr = true;\n', 'utf-8');

    // 1. No origin remote configured -> friendly error
    const noRemoteRes = await service.createPullRequestFromWorktree({
      workspaceRoot: worktreePath,
      title: 'feat: add pr feature',
    });
    expect(noRemoteRes.success).toBe(false);
    expect(noRemoteRes.branch).toBe(branch);
    expect(noRemoteRes.message).toMatch(/origin/);

    // Verify dirty change was committed
    const postCommitStatus = await service.getStatus(worktreePath);
    expect(postCommitStatus.isDirty).toBe(false);

    // 2. Setup a local bare remote as origin so git push succeeds
    const bareRemoteDir = path.join(testRoot, `bare-remote-${Date.now()}.git`);
    await fs.mkdir(bareRemoteDir, { recursive: true });
    await execFileAsync('git', ['init', '--bare'], { cwd: bareRemoteDir });
    await execFileAsync('git', ['remote', 'add', 'origin', bareRemoteDir], { cwd: worktreePath });

    // 2a. Missing gh CLI (ENOENT) -> missingGhCli: true
    const enoentErr = Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' });
    const ghEnoentSpy = vi.spyOn(service, 'executeGh').mockRejectedValueOnce(enoentErr);

    const missingGhRes = await service.createPullRequestFromWorktree({
      workspaceRoot: worktreePath,
      title: 'feat: add pr feature',
    });
    expect(missingGhRes.success).toBe(false);
    expect(missingGhRes.missingGhCli).toBe(true);
    expect(missingGhRes.branch).toBe(branch);
    ghEnoentSpy.mockRestore();

    // 2b. Successful gh pr create -> extracts URL and passes array args
    const ghSuccessSpy = vi.spyOn(service, 'executeGh').mockResolvedValueOnce({
      stdout: 'https://github.com/harni-org/harni/pull/42\n',
      stderr: '',
    });

    const successRes = await service.createPullRequestFromWorktree({
      workspaceRoot: worktreePath,
      title: 'feat: add pr feature',
      body: 'Automated PR body',
      baseBranch: 'main',
      draft: true,
    });
    expect(successRes.success).toBe(true);
    expect(successRes.url).toBe('https://github.com/harni-org/harni/pull/42');
    expect(successRes.branch).toBe(branch);
    expect(ghSuccessSpy).toHaveBeenCalledWith(
      [
        'pr',
        'create',
        '--title',
        'feat: add pr feature',
        '--body',
        'Automated PR body',
        '--base',
        'main',
        '--draft',
      ],
      expect.objectContaining({
        cwd: path.resolve(worktreePath),
        timeout: 60000,
      }),
    );

    ghSuccessSpy.mockRestore();
    await execFileAsync('git', ['remote', 'remove', 'origin'], { cwd: worktreePath });
    await service.discardWorktree(gitRepoDir, 'pr-sess-1');
  }, 20000);

  it('blocks disallowed git flags/subcommands in executeGit and avoids double-unescaping \\\\t in unquoteGitPath', async () => {
    const opts = { cwd: gitRepoDir, timeout: 5000, windowsHide: true, maxBuffer: 1024 * 1024 };
    await expect(service.executeGit(['status', '--upload-pack=evil'], opts)).rejects.toThrow(
      /Disallowed git option/i,
    );
    await expect(service.executeGit(['status', '--receive-pack=evil'], opts)).rejects.toThrow(
      /Disallowed git option/i,
    );
    await expect(service.executeGit(['status', '--exec=evil'], opts)).rejects.toThrow(
      /Disallowed git option/i,
    );
    await expect(service.executeGit(['clone', 'https://example.com/repo.git'], opts)).rejects.toThrow(
      /Disallowed git subcommand/i,
    );
    await expect(service.executeGit(['fetch', 'origin'], opts)).rejects.toThrow(
      /Disallowed git subcommand/i,
    );

    const unquote = (service as unknown as { unquoteGitPath: (raw: string) => string }).unquoteGitPath.bind(
      service,
    );
    expect(unquote('"dir\\\\tfile.txt"')).toBe('dir\\tfile.txt');
    expect(unquote('"dir\\tfile.txt"')).toBe('dir\tfile.txt');
    expect(unquote('"line1\\nline2"')).toBe('line1\nline2');
    expect(unquote('"quote\\"here"')).toBe('quote"here');
  });

  it('preserves full filename on first-line unstaged modifications and handles CJK/spaced untracked files in getStatus', async () => {
    await fs.writeFile(path.join(gitRepoDir, 'hello.txt'), 'first line unstaged edit', 'utf-8');
    const cjkSpaced = '測試 檔案.txt';
    await fs.writeFile(path.join(gitRepoDir, cjkSpaced), 'content', 'utf-8');

    const status = await service.getStatus(gitRepoDir);
    expect(status.isDirty).toBe(true);
    expect(status.files).toContain('hello.txt');
    expect(status.files).not.toContain('ello.txt');
    expect(status.untracked).toContain(cjkSpaced);

    await execFileAsync('git', ['checkout', '--', 'hello.txt'], { cwd: gitRepoDir });
    await fs.rm(path.join(gitRepoDir, cjkSpaced), { force: true });
  });

  it('skips worktree deletion when branch suffix is empty and rejects binary files in getFileDiffContents', async () => {
    const keepDir = path.join(gitRepoDir, '.harni-worktrees', 'keep-session');
    await fs.mkdir(keepDir, { recursive: true });
    await fs.writeFile(path.join(keepDir, 'marker.txt'), 'keep', 'utf-8');

    const mockBranchRunGit = service.runGit.bind(service);
    const spy = vi.spyOn(service, 'runGit').mockImplementation(async (args, cwd, timeout) => {
      if (args[0] === 'branch' && args[1] === '--list') {
        return { exitCode: 0, stdout: '  harni/task-\n', stderr: '' };
      }
      if (args[0] === 'branch' && args[1] === '-D') {
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      if (args[0] === 'worktree' && args[1] === 'remove') {
        throw new Error('should not invoke worktree remove for empty sessionId');
      }
      return mockBranchRunGit(args, cwd, timeout);
    });
    try {
      await service.pruneStaleBranches(gitRepoDir);
      // Wait: step 3 removes unregistered dirs; verify step 2 never passed worktrees root itself
      expect(
        spy.mock.calls.some(
          (c) => c[0][0] === 'worktree' && c[0][1] === 'remove',
        ),
      ).toBe(false);
    } finally {
      spy.mockRestore();
      await fs.rm(path.join(gitRepoDir, '.harni-worktrees'), { recursive: true, force: true }).catch(() => {});
    }

    const binPath = path.join(gitRepoDir, 'sample.bin');
    await fs.writeFile(binPath, Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02]));
    try {
      await expect(service.getFileDiffContents(gitRepoDir, 'sample.bin')).rejects.toThrow(/binary/i);
    } finally {
      await fs.rm(binPath, { force: true }).catch(() => {});
    }
  });
});
