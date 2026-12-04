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
});
