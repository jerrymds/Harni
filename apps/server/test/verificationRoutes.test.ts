import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createApp } from '../src/server.js';
import type { AppInstance } from '../src/types/server.js';
import type {
  CreatePullRequestResult,
  VerificationReport,
  WorktreeMergeResult,
  WorktreeTargetInfo,
} from '@harni/types';

const execFileAsync = promisify(execFile);

describe('Verification & Worktree Gate Routes', () => {
  const tempDir = path.resolve(`temp_server_test_verification_${Date.now()}`);
  const repoDir = path.join(tempDir, 'repo');
  let app: AppInstance;
  let port: number;

  beforeAll(async () => {
    await fs.mkdir(repoDir, { recursive: true });
    await execFileAsync('git', ['init'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'core.autocrlf', 'false'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.email', 'test@harni.local'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.name', 'Harni Test'], { cwd: repoDir });

    await fs.writeFile(path.join(repoDir, 'index.ts'), 'export const ok = 1;\n', 'utf-8');
    await execFileAsync('git', ['add', '.'], { cwd: repoDir });
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    app = createApp({
      port: 0,
      workspaceRoot: repoDir,
      dbPath: path.join(tempDir, 'harni-verify-test.db'),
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

  it('supports GET /api/verification/latest, POST /api/verification/run, and rejects unauthorized workspaceRoot', async () => {
    // 1. Initially null
    const initialRes = await fetch(`http://127.0.0.1:${port}/api/verification/latest`);
    expect(initialRes.status).toBe(200);
    const initialJson = (await initialRes.json()) as { report: VerificationReport | null };
    expect(initialJson.report).toBeNull();

    // 2. Run verification (repo has no scripts -> all skipped -> passed: true)
    const runRes = await fetch(`http://127.0.0.1:${port}/api/verification/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ failFast: false }),
    });
    expect(runRes.status).toBe(200);
    const runReport = (await runRes.json()) as VerificationReport;
    expect(runReport.passed).toBe(true);
    expect(runReport.stages.map((s) => s.stage)).toEqual([
      'typecheck',
      'lint',
      'build',
      'test',
    ]);

    // 3. Latest now returns the cached report
    const latestRes = await fetch(`http://127.0.0.1:${port}/api/verification/latest`);
    expect(latestRes.status).toBe(200);
    const latestJson = (await latestRes.json()) as { report: VerificationReport | null };
    expect(latestJson.report?.passed).toBe(true);
    expect(latestJson.report?.timestamp).toBe(runReport.timestamp);

    // 4. Unauthorized workspaceRoot -> 403
    const outsideRoot = path.resolve(tempDir, '..');
    const secRes = await fetch(`http://127.0.0.1:${port}/api/verification/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceRoot: outsideRoot }),
    });
    expect(secRes.status).toBe(403);
  });

  it('returns 422 when POST /api/worktrees/merge or /api/swarm/:sessionId/worktree is blocked by verification', async () => {
    const blockedReport: VerificationReport = {
      passed: false,
      workspaceRoot: repoDir,
      failedStage: 'typecheck',
      totalDurationMs: 120,
      timestamp: Date.now(),
      stages: [
        {
          stage: 'typecheck',
          status: 'failed',
          command: 'pnpm typecheck',
          exitCode: 1,
          durationMs: 120,
          errorSummary: 'error TS2322',
        },
        { stage: 'lint', status: 'skipped', durationMs: 0 },
        { stage: 'build', status: 'skipped', durationMs: 0 },
        { stage: 'test', status: 'skipped', durationMs: 0 },
      ],
    };

    const mergeSpy = vi.spyOn(app.engine, 'mergeWorktree').mockResolvedValueOnce({
      success: false,
      blockedByVerification: true,
      verificationReport: blockedReport,
      message: 'Blocked by verification',
    });

    const mergeRes = await fetch(`http://127.0.0.1:${port}/api/worktrees/merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'sess_1' }),
    });
    expect(mergeRes.status).toBe(422);
    const mergeBody = (await mergeRes.json()) as WorktreeMergeResult;
    expect(mergeBody.blockedByVerification).toBe(true);
    expect(mergeBody.verificationReport?.failedStage).toBe('typecheck');

    const swarmSpy = vi.spyOn(app.engine, 'manageSwarmWorktree').mockResolvedValueOnce({
      success: false,
      blockedByVerification: true,
      verificationReport: blockedReport,
      message: 'Blocked by verification',
    });

    const swarmRes = await fetch(`http://127.0.0.1:${port}/api/swarm/sess_1/worktree`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subagentId: 'sub_1', action: 'merge', force: false }),
    });
    expect(swarmRes.status).toBe(422);
    const swarmBody = (await swarmRes.json()) as WorktreeMergeResult;
    expect(swarmBody.blockedByVerification).toBe(true);
    expect(swarmSpy).toHaveBeenCalledWith('sess_1', 'sub_1', 'merge', undefined, {
      verifyBeforeMerge: undefined,
      force: false,
      stages: undefined,
    });

    mergeSpy.mockRestore();
    swarmSpy.mockRestore();
  });

  it('supports GET /api/worktrees and POST /api/worktrees/create-pr authorization & error handling', async () => {
    const mockTargets: WorktreeTargetInfo[] = [
      {
        id: 'session:sess_wt_1',
        kind: 'session',
        label: 'harni/task-sess_wt_1',
        sessionId: 'sess_wt_1',
        branch: 'harni/task-sess_wt_1',
        worktreePath: path.join(repoDir, '.harni-worktrees', 'sess_wt_1'),
      },
      {
        id: 'swarm:sess_wt_1:sub_1',
        kind: 'swarm',
        label: 'coder',
        sessionId: 'sess_wt_1',
        subagentId: 'sub_1',
        branch: 'harni/task-sub_1',
        worktreePath: path.join(repoDir, '.harni-worktrees', 'sub_1'),
      },
    ];
    const listSpy = vi.spyOn(app.engine, 'listActiveWorktrees').mockReturnValueOnce(mockTargets);

    const listRes = await fetch(`http://127.0.0.1:${port}/api/worktrees`);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { worktrees: WorktreeTargetInfo[] };
    expect(listBody.worktrees).toHaveLength(2);
    expect(listBody.worktrees[0]?.kind).toBe('session');
    expect(listBody.worktrees[1]?.kind).toBe('swarm');
    listSpy.mockRestore();

    // 1. Unauthorized workspaceRoot -> 403
    const outsideRoot = path.resolve(tempDir, '..');
    const unauthRes = await fetch(`http://127.0.0.1:${port}/api/worktrees/create-pr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceRoot: outsideRoot, title: 'bad' }),
    });
    expect(unauthRes.status).toBe(403);

    // 2. Repo has no origin remote -> 400 with structured error
    const noRemoteRes = await fetch(`http://127.0.0.1:${port}/api/worktrees/create-pr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceRoot: repoDir, title: 'feat: test' }),
    });
    expect(noRemoteRes.status).toBe(400);
    const noRemoteBody = (await noRemoteRes.json()) as CreatePullRequestResult;
    expect(noRemoteBody.success).toBe(false);
    expect(noRemoteBody.message).toMatch(/origin/);

    // 3. Mock missing gh CLI -> 400 with missingGhCli: true
    const prSpy = vi.spyOn(app.engine, 'createWorktreePullRequest').mockResolvedValueOnce({
      success: false,
      missingGhCli: true,
      branch: 'harni/task-sess_wt_1',
      message: 'gh CLI missing',
    });
    const missingGhRes = await fetch(`http://127.0.0.1:${port}/api/worktrees/create-pr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceRoot: repoDir, title: 'feat: test' }),
    });
    expect(missingGhRes.status).toBe(400);
    const missingGhBody = (await missingGhRes.json()) as CreatePullRequestResult;
    expect(missingGhBody.missingGhCli).toBe(true);

    // 4. Mock PR success -> 200 with URL
    prSpy.mockResolvedValueOnce({
      success: true,
      url: 'https://github.com/harni/test/pull/99',
      branch: 'harni/task-sess_wt_1',
      message: 'PR created',
    });
    const okRes = await fetch(`http://127.0.0.1:${port}/api/worktrees/create-pr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceRoot: repoDir, title: 'feat: ok', draft: true }),
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as CreatePullRequestResult;
    expect(okBody.success).toBe(true);
    expect(okBody.url).toBe('https://github.com/harni/test/pull/99');
    prSpy.mockRestore();
  });
});
