import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DiffReviewPanel } from './DiffReviewPanel.js';
import { useAgentStore } from '../../store/useAgentStore.js';

describe('DiffReviewPanel Component', () => {
  beforeEach(() => {
    useAgentStore.setState({
      isDiffReviewOpen: true,
      isDocumentViewerOpen: false,
      activeDiff: null,
      status: 'idle',
      currentSessionId: 'sess_diff_1',
      sessions: [
        {
          id: 'sess_diff_1',
          folderId: 'f1',
          title: 'Diff Test',
          mode: 'code',
          createdAt: 1,
          messageCount: 0,
        },
      ],
      folders: [{ id: 'f1', name: 'Workspace', path: '/repo', createdAt: 1 }],
      activeFolderId: 'f1',
      workspaceInfo: { rootPath: '/repo', totalFiles: 2, isGitRepo: true },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders changed files, opens Monaco Diff on click, supports two-step single-file revert, and triggers AI commit', async () => {
    const sendPromptSpy = vi.fn();
    useAgentStore.setState({ sendPrompt: sendPromptSpy });

    let callCount = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/git/changes')) {
        callCount += 1;
        if (callCount === 1) {
          return new Response(
            JSON.stringify({
              isGitRepo: true,
              files: [
                { path: 'src/index.ts', status: 'modified', additions: 5, deletions: 2 },
                { path: 'notes.txt', status: 'untracked', additions: 3, deletions: 1 },
              ],
              totalAdditions: 8,
              totalDeletions: 3,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            isGitRepo: true,
            files: [{ path: 'src/index.ts', status: 'modified', additions: 5, deletions: 2 }],
            totalAdditions: 5,
            totalDeletions: 2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/git/file-diff')) {
        return new Response(
          JSON.stringify({
            path: 'src/index.ts',
            originalContent: 'old',
            newContent: 'new',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/git/revert-file')) {
        return new Response(
          JSON.stringify({ success: true, path: 'notes.txt', message: 'Reverted' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    });

    render(<DiffReviewPanel />);

    // Wait for list to render
    await waitFor(() => {
      expect(screen.getByText('src/index.ts')).toBeInTheDocument();
      expect(screen.getByText('notes.txt')).toBeInTheDocument();
    });

    expect(screen.getByText('2 個檔案')).toBeInTheDocument();
    expect(screen.getByText('+8')).toBeInTheDocument();
    expect(screen.getByText('-3')).toBeInTheDocument();

    // Two-step revert on notes.txt
    const revertButtons = screen.getAllByRole('button', { name: '還原' });
    fireEvent.click(revertButtons[1]!);
    expect(screen.getByRole('button', { name: '確認還原' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '確認還原' }));

    await waitFor(() => {
      expect(screen.queryByText('notes.txt')).not.toBeInTheDocument();
    });
    expect(
      fetchSpy.mock.calls.some(([u, init]) => String(u).includes('/api/git/revert-file') && init?.method === 'POST'),
    ).toBe(true);

    // Click file row -> opens Monaco DiffEditor and closes DiffReviewPanel
    fireEvent.click(screen.getByTestId('diff-review-file-src/index.ts'));
    await waitFor(() => {
      expect(useAgentStore.getState().isDocumentViewerOpen).toBe(true);
      expect(useAgentStore.getState().activeDiff?.path).toBe('src/index.ts');
      expect(useAgentStore.getState().isDiffReviewOpen).toBe(false);
    });

    // Re-open and test AI Generate Commit button
    useAgentStore.setState({ isDiffReviewOpen: true });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /AI 生成 Commit/ })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /AI 生成 Commit/ }));
    expect(sendPromptSpy).toHaveBeenCalledWith(
      '請使用 git_smart_commit 技能檢查當前 Git 異動並生成標準 Commit Message，不要執行測試',
    );
    expect(useAgentStore.getState().isDiffReviewOpen).toBe(false);
  });

  it('displays verification gate bar, runs full verification, renders stage badges, and toggles failure summary', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/git/changes')) {
        return new Response(
          JSON.stringify({
            isGitRepo: true,
            files: [],
            totalAdditions: 0,
            totalDeletions: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/verification/latest')) {
        return new Response(JSON.stringify({ report: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/verification/run')) {
        return new Response(
          JSON.stringify({
            passed: false,
            workspaceRoot: '/repo',
            failedStage: 'typecheck',
            totalDurationMs: 450,
            timestamp: 123456,
            stages: [
              {
                stage: 'typecheck',
                status: 'failed',
                command: 'pnpm typecheck',
                exitCode: 2,
                durationMs: 300,
                errorSummary: 'src/app.ts(5,1): error TS2322: Type mismatch',
              },
              { stage: 'lint', status: 'skipped', durationMs: 0 },
              { stage: 'build', status: 'passed', command: 'pnpm build', exitCode: 0, durationMs: 150 },
              { stage: 'test', status: 'skipped', durationMs: 0 },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    });

    render(<DiffReviewPanel />);

    await waitFor(() => {
      expect(screen.getByTestId('verification-gate-bar')).toBeInTheDocument();
      expect(screen.getByText('尚未執行驗證')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('run-verification-btn'));

    await waitFor(() => {
      expect(screen.getByText('驗證失敗 (typecheck)')).toBeInTheDocument();
      expect(screen.getByTestId('verification-stage-typecheck')).toBeInTheDocument();
      expect(screen.getByTestId('verification-stage-lint')).toBeInTheDocument();
      expect(screen.getByTestId('verification-stage-build')).toBeInTheDocument();
      expect(screen.getByTestId('verification-stage-test')).toBeInTheDocument();
      expect(screen.getByTestId('verification-error-summary')).toHaveTextContent(
        'error TS2322: Type mismatch',
      );
    });

    const runCall = fetchSpy.mock.calls.find(([u]) => String(u).includes('/api/verification/run'));
    expect(runCall).toBeDefined();
    expect(JSON.parse(String(runCall?.[1]?.body))).toEqual({
      workspaceRoot: '/repo',
      failFast: false,
    });

    // Clicking failed stage badge toggles error summary off and back on
    fireEvent.click(screen.getByTestId('verification-stage-typecheck'));
    expect(screen.queryByTestId('verification-error-summary')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('verification-stage-typecheck'));
    expect(screen.getByTestId('verification-error-summary')).toBeInTheDocument();
  });

  it('switches worktree targets, handles 422 Force Merge, supports Discard confirmation, and creates PR', async () => {
    let activeWorktreesList = [
      {
        id: 'session:sess_diff_1',
        kind: 'session',
        label: 'harni/task-sess_diff_1',
        sessionId: 'sess_diff_1',
        branch: 'harni/task-sess_diff_1',
        worktreePath: '/repo/.harni-worktrees/sess_diff_1',
      },
      {
        id: 'swarm:sess_diff_1:sub_coder',
        kind: 'swarm',
        label: 'coder',
        sessionId: 'sess_diff_1',
        subagentId: 'sub_coder',
        branch: 'harni/task-sub_coder',
        worktreePath: '/repo/.harni-worktrees/sub_coder',
      },
    ];

    const loadDirectorySpy = vi.fn();
    useAgentStore.setState({ loadDirectory: loadDirectorySpy });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/worktrees/create-pr')) {
        return new Response(
          JSON.stringify({
            success: true,
            url: 'https://github.com/harni/repo/pull/101',
            branch: 'harni/task-sess_diff_1',
            message: 'PR created: https://github.com/harni/repo/pull/101',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/worktrees/merge')) {
        const body = JSON.parse(String(init?.body || '{}')) as { force?: boolean };
        if (!body.force) {
          return new Response(
            JSON.stringify({
              success: false,
              blockedByVerification: true,
              message: 'Verification blocked merge',
              verificationReport: {
                passed: false,
                workspaceRoot: '/repo/.harni-worktrees/sess_diff_1',
                failedStage: 'lint',
                totalDurationMs: 210,
                timestamp: 99999,
                stages: [
                  { stage: 'typecheck', status: 'passed', command: 'pnpm typecheck', durationMs: 100 },
                  {
                    stage: 'lint',
                    status: 'failed',
                    command: 'pnpm lint',
                    exitCode: 1,
                    durationMs: 110,
                    errorSummary: 'Lint error in worktree_file.ts',
                  },
                  { stage: 'build', status: 'skipped', durationMs: 0 },
                  { stage: 'test', status: 'skipped', durationMs: 0 },
                ],
              },
            }),
            { status: 422, headers: { 'Content-Type': 'application/json' } },
          );
        }
        activeWorktreesList = activeWorktreesList.filter((w) => w.id !== 'session:sess_diff_1');
        return new Response(
          JSON.stringify({
            success: true,
            message: 'Merged with force',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/swarm/sess_diff_1/worktree')) {
        activeWorktreesList = activeWorktreesList.filter((w) => w.id !== 'swarm:sess_diff_1:sub_coder');
        return new Response(
          JSON.stringify({
            success: true,
            message: 'Swarm worktree discarded',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/worktrees')) {
        return new Response(JSON.stringify({ worktrees: activeWorktreesList }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/git/changes')) {
        const isWt = url.includes(encodeURIComponent('/repo/.harni-worktrees/sess_diff_1'));
        return new Response(
          JSON.stringify({
            isGitRepo: true,
            files: isWt
              ? [{ path: 'worktree_file.ts', status: 'added', additions: 10, deletions: 0 }]
              : [{ path: 'main_file.ts', status: 'modified', additions: 1, deletions: 0 }],
            totalAdditions: isWt ? 10 : 1,
            totalDeletions: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/verification/latest')) {
        return new Response(JSON.stringify({ report: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200 });
    });

    render(<DiffReviewPanel />);

    // Target switcher appears with main + 2 worktrees
    await waitFor(() => {
      expect(screen.getByTestId('worktree-target-switcher')).toBeInTheDocument();
      expect(screen.getByTestId('target-switch-main')).toBeInTheDocument();
      expect(screen.getByTestId('target-switch-session:sess_diff_1')).toBeInTheDocument();
      expect(screen.getByTestId('target-switch-swarm:sess_diff_1:sub_coder')).toBeInTheDocument();
    });
    expect(screen.getByText('main_file.ts')).toBeInTheDocument();

    // Switch to session worktree -> re-fetches diff for worktree path & shows delivery footer
    fireEvent.click(screen.getByTestId('target-switch-session:sess_diff_1'));
    await waitFor(() => {
      expect(screen.getByText('worktree_file.ts')).toBeInTheDocument();
      expect(screen.getByTestId('worktree-delivery-bar')).toBeInTheDocument();
    });

    // Create PR -> shows clickable PR link
    fireEvent.change(screen.getByTestId('worktree-pr-title-input'), {
      target: { value: 'feat: isolated change' },
    });
    fireEvent.click(screen.getByTestId('worktree-create-pr-btn'));
    await waitFor(() => {
      const link = screen.getByTestId('pr-result-link');
      expect(link).toHaveAttribute('href', 'https://github.com/harni/repo/pull/101');
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    });

    // Accept & Merge -> hits 422 -> renders failed verification report + Force Merge button
    fireEvent.click(screen.getByTestId('worktree-accept-merge-btn'));
    await waitFor(() => {
      expect(screen.getByText('驗證失敗 (lint)')).toBeInTheDocument();
      expect(screen.getByTestId('verification-error-summary')).toHaveTextContent(
        'Lint error in worktree_file.ts',
      );
      expect(screen.getByTestId('worktree-force-merge-btn')).toBeInTheDocument();
    });

    // Click Force Merge -> sends force: true, refreshes directory, and switches back to main
    fireEvent.click(screen.getByTestId('worktree-force-merge-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('worktree-delivery-success')).toBeInTheDocument();
      expect(screen.queryByTestId('worktree-delivery-bar')).not.toBeInTheDocument();
    });
    const forceCall = fetchSpy.mock.calls.find(
      ([u, init]) =>
        String(u).includes('/api/worktrees/merge') &&
        JSON.parse(String(init?.body || '{}')).force === true,
    );
    expect(forceCall).toBeDefined();
    expect(loadDirectorySpy).toHaveBeenCalledWith('');

    // Switch to swarm worktree and test two-step Discard confirmation
    fireEvent.click(screen.getByTestId('target-switch-swarm:sess_diff_1:sub_coder'));
    await waitFor(() => {
      expect(screen.getByTestId('worktree-discard-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('worktree-discard-btn'));
    expect(screen.getByTestId('worktree-confirm-discard-btn')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('worktree-confirm-discard-btn'));

    await waitFor(() => {
      const discardCall = fetchSpy.mock.calls.find(([u]) =>
        String(u).includes('/api/swarm/sess_diff_1/worktree'),
      );
      expect(discardCall).toBeDefined();
      expect(JSON.parse(String(discardCall?.[1]?.body || '{}'))).toEqual({
        subagentId: 'sub_coder',
        action: 'discard',
      });
      expect(screen.queryByTestId('worktree-delivery-bar')).not.toBeInTheDocument();
    });
  });

  it('auto-selects target worktree when opened via openDiffReviewForTarget and resets on close', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/worktrees')) {
        return new Response(
          JSON.stringify({
            worktrees: [
              {
                id: 'session:sess_diff_1',
                kind: 'session',
                label: 'harni/task-sess_diff_1',
                sessionId: 'sess_diff_1',
                branch: 'harni/task-sess_diff_1',
                worktreePath: '/repo/.harni-worktrees/sess_diff_1',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/git/changes')) {
        return new Response(
          JSON.stringify({ isGitRepo: true, files: [], totalAdditions: 0, totalDeletions: 0 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/verification/latest')) {
        return new Response(JSON.stringify({ report: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200 });
    });

    useAgentStore.getState().setDiffReviewOpen(false);
    useAgentStore.getState().openDiffReviewForTarget('/repo/.harni-worktrees/sess_diff_1');
    expect(useAgentStore.getState().diffReviewTargetPath).toBe('/repo/.harni-worktrees/sess_diff_1');

    render(<DiffReviewPanel />);

    await waitFor(() => {
      expect(screen.getByTestId('worktree-delivery-bar')).toBeInTheDocument();
    });

    useAgentStore.getState().setDiffReviewOpen(false);
    expect(useAgentStore.getState().diffReviewTargetPath).toBeNull();
  });
});
