import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createApp } from '../src/server.js';
import type { AppInstance } from '../src/types/server.js';
import type {
  FileDiff,
  GitFileRevertResult,
  GitWorkingTreeChangesResponse,
} from '@harni/types';

const execFileAsync = promisify(execFile);

describe('Git Changes & Single-File Revert Routes', () => {
  const tempDir = path.resolve(`temp_server_test_git_changes_${Date.now()}`);
  const repoDir = path.join(tempDir, 'repo');
  let app: AppInstance;
  let port: number;

  beforeAll(async () => {
    await fs.mkdir(repoDir, { recursive: true });
    await execFileAsync('git', ['init'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'core.autocrlf', 'false'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.email', 'test@harni.local'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.name', 'Harni Test'], { cwd: repoDir });

    await fs.writeFile(path.join(repoDir, 'app.ts'), 'const v = 1;\n', 'utf-8');
    await execFileAsync('git', ['add', 'app.ts'], { cwd: repoDir });
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    app = createApp({
      port: 0,
      workspaceRoot: repoDir,
      dbPath: path.join(tempDir, 'harni-test.db'),
    });
    port = await app.start();
  });

  afterAll(async () => {
    if (app) await app.stop();
    await new Promise((r) => setTimeout(r, 150));
    try {
      await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
    } catch {
      // ignore
    }
  });

  it('lists working tree changes, serves file diffs, reverts single file, and invalidates fsService cache', async () => {
    await fs.writeFile(path.join(repoDir, 'app.ts'), 'const v = 2;\nconst b = 3;\n', 'utf-8');
    await fs.writeFile(path.join(repoDir, 'new_note.txt'), 'line 1\nline 2\n', 'utf-8');

    // 1. GET /api/git/changes
    const changesRes = await fetch(`http://127.0.0.1:${port}/api/git/changes`);
    expect(changesRes.ok).toBe(true);
    const changes = (await changesRes.json()) as GitWorkingTreeChangesResponse;
    expect(changes.isGitRepo).toBe(true);
    expect(changes.files.map((f) => f.path)).toEqual(['app.ts', 'new_note.txt']);
    expect(changes.files.find((f) => f.path === 'app.ts')?.status).toBe('modified');
    expect(changes.files.find((f) => f.path === 'new_note.txt')?.status).toBe('untracked');
    expect(changes.totalAdditions).toBeGreaterThanOrEqual(4);

    // 2. GET /api/git/file-diff (missing path -> 400)
    const missingPathDiff = await fetch(`http://127.0.0.1:${port}/api/git/file-diff`);
    expect(missingPathDiff.status).toBe(400);

    // 3. GET /api/git/file-diff (valid)
    const diffRes = await fetch(
      `http://127.0.0.1:${port}/api/git/file-diff?path=${encodeURIComponent('app.ts')}`,
    );
    expect(diffRes.ok).toBe(true);
    const diff = (await diffRes.json()) as FileDiff;
    expect(diff.path).toBe('app.ts');
    expect(diff.originalContent).toBe('const v = 1;\n');
    expect(diff.newContent).toBe('const v = 2;\nconst b = 3;\n');

    // 4. Path traversal rejected on file-diff and revert-file
    const traversalDiffRes = await fetch(
      `http://127.0.0.1:${port}/api/git/file-diff?path=${encodeURIComponent('../outside.txt')}`,
    );
    expect(traversalDiffRes.status).toBe(403);

    const traversalRevertRes = await fetch(`http://127.0.0.1:${port}/api/git/revert-file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '../outside.txt' }),
    });
    expect(traversalRevertRes.status).toBe(403);

    // 5. POST /api/git/revert-file (missing path -> 400)
    const missingBodyPathRes = await fetch(`http://127.0.0.1:${port}/api/git/revert-file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(missingBodyPathRes.status).toBe(400);

    // 6. POST /api/git/revert-file (valid) calls fsService.invalidateCache & notifyTreeChange
    const invalidateSpy = vi.spyOn(app.fsService, 'invalidateCache');
    const notifySpy = vi.spyOn(app.fsService, 'notifyTreeChange');

    const revertTrackedRes = await fetch(`http://127.0.0.1:${port}/api/git/revert-file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'app.ts' }),
    });
    expect(revertTrackedRes.ok).toBe(true);
    const revertTracked = (await revertTrackedRes.json()) as GitFileRevertResult;
    expect(revertTracked.success).toBe(true);
    expect(revertTracked.path).toBe('app.ts');
    expect(await fs.readFile(path.join(repoDir, 'app.ts'), 'utf-8')).toBe('const v = 1;\n');
    expect(invalidateSpy).toHaveBeenCalledWith(repoDir);
    expect(notifySpy).toHaveBeenCalledWith(repoDir);

    const revertUntrackedRes = await fetch(`http://127.0.0.1:${port}/api/git/revert-file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'new_note.txt' }),
    });
    expect(revertUntrackedRes.ok).toBe(true);
    await expect(fs.access(path.join(repoDir, 'new_note.txt'))).rejects.toThrow();

    invalidateSpy.mockRestore();
    notifySpy.mockRestore();

    // 7. Unauthorized workspaceRoot -> 403
    const outsideRoot = path.resolve(tempDir, '..');
    const secRes = await fetch(
      `http://127.0.0.1:${port}/api/git/changes?workspaceRoot=${encodeURIComponent(outsideRoot)}`,
    );
    expect(secRes.status).toBe(403);
  });
});
