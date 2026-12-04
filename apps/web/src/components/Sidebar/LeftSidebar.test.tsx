import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { LeftSidebar } from './LeftSidebar.js';
import { useAgentStore } from '../../store/useAgentStore.js';

describe('LeftSidebar Component', () => {
  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(JSON.stringify({ sessions: [], folders: [] }), { status: 200 });
    });

    useAgentStore.setState({
      folders: [
        { id: 'folder_default', name: '預設目錄', path: '/test/path', createdAt: 0, isCollapsed: false },
      ],
      activeFolderId: 'folder_default',
      sessions: [
        {
          id: 'sess_1',
          folderId: 'folder_default',
          title: '對話一',
          status: 'idle',
          messages: [],
          messageCount: 0,
          mode: 'code',
          createdAt: 1000,
          updatedAt: 1000,
        },
      ],
      currentSessionId: 'sess_1',
      fileTree: [
        { name: 'src', path: 'src', type: 'directory', children: [] },
      ],
    });
  });

  it('renders tab buttons for Sessions and Files and defaults to Sessions', () => {
    render(<LeftSidebar />);

    expect(screen.getByRole('button', { name: /對話歷史/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /專案檔案/i })).toBeInTheDocument();

    // Default sessions tab is visible
    expect(screen.getByText('新增專案目錄')).toBeInTheDocument();
    expect(screen.getByText('預設目錄')).toBeInTheDocument();
  });

  it('switches to Files tab and renders FileTree when clicking 專案檔案', () => {
    render(<LeftSidebar />);

    const filesTabBtn = screen.getByRole('button', { name: /專案檔案/i });
    fireEvent.click(filesTabBtn);

    // FileTree should be rendered with src
    expect(screen.getByText('Files')).toBeInTheDocument();
    expect(screen.getByText('src')).toBeInTheDocument();

    // Sessions should not be visible
    expect(screen.queryByText('新增專案目錄')).not.toBeInTheDocument();

    // Switch back to Sessions
    const sessionsTabBtn = screen.getByRole('button', { name: /對話歷史/i });
    fireEvent.click(sessionsTabBtn);

    expect(screen.getByText('新增專案目錄')).toBeInTheDocument();
    expect(screen.queryByText('Files')).not.toBeInTheDocument();
  });

  it('supports session search by title and message content, pin sorting, inline rename, and markdown export', () => {
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    useAgentStore.setState({
      sessions: [
        {
          id: 'sess_old',
          folderId: 'folder_default',
          title: 'Older Session',
          status: 'idle',
          messages: [{ id: 'm1', role: 'user', content: 'secret keyword alpha', timestamp: 100 }],
          messageCount: 1,
          mode: 'code',
          pinned: false,
          createdAt: 1000,
          updatedAt: 1000,
        },
        {
          id: 'sess_new',
          folderId: 'folder_default',
          title: 'Newer Session',
          status: 'idle',
          messages: [{ id: 'm2', role: 'user', content: 'hello world', timestamp: 200 }],
          messageCount: 1,
          mode: 'code',
          pinned: false,
          createdAt: 2000,
          updatedAt: 2000,
        },
      ],
      currentSessionId: 'sess_new',
    });

    render(<LeftSidebar />);

    // Search by message content
    const searchInput = screen.getByTestId('session-search-input');
    fireEvent.change(searchInput, { target: { value: 'keyword alpha' } });
    expect(screen.getByText('Older Session')).toBeInTheDocument();
    expect(screen.queryByText('Newer Session')).not.toBeInTheDocument();

    // Clear search
    fireEvent.click(screen.getByRole('button', { name: '清除搜尋' }));
    expect(screen.getByText('Newer Session')).toBeInTheDocument();

    // Pin Older Session -> moves to top
    const pinButtons = screen.getAllByRole('button', { name: '釘選對話' });
    // Newer Session is first before pinning Older Session
    fireEvent.click(pinButtons[1]!);
    expect(useAgentStore.getState().sessions.find((s) => s.id === 'sess_old')?.pinned).toBe(true);

    // Rename Older Session inline
    const renameButtons = screen.getAllByRole('button', { name: '重新命名對話' });
    fireEvent.click(renameButtons[0]!);
    const renameInput = screen.getByTestId('rename-session-input-sess_old');
    fireEvent.change(renameInput, { target: { value: 'Pinned Renamed' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    expect(useAgentStore.getState().sessions.find((s) => s.id === 'sess_old')?.title).toBe('Pinned Renamed');

    // Export Markdown
    const exportButtons = screen.getAllByRole('button', { name: '匯出對話 Markdown' });
    fireEvent.click(exportButtons[0]!);
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);

    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
    clickSpy.mockRestore();
  });

  it('expands collapsed matching folders and hides non-matching folders during active search', () => {
    useAgentStore.setState({
      folders: [
        { id: 'folder_default', name: '預設目錄', path: '/test/default', createdAt: 0, isCollapsed: false },
        { id: 'folder_collapsed', name: '收合目錄', path: '/test/collapsed', createdAt: 1, isCollapsed: true },
        { id: 'folder_empty', name: '無關目錄', path: '/test/empty', createdAt: 2, isCollapsed: false },
      ],
      activeFolderId: 'folder_default',
      sessions: [
        {
          id: 'sess_default',
          folderId: 'folder_default',
          title: 'General Chat',
          status: 'idle',
          messages: [],
          messageCount: 0,
          mode: 'code',
          createdAt: 1000,
          updatedAt: 1000,
        },
        {
          id: 'sess_hidden',
          folderId: 'folder_collapsed',
          title: 'Target Auth Bugfix',
          status: 'idle',
          messages: [],
          messageCount: 0,
          mode: 'code',
          createdAt: 2000,
          updatedAt: 2000,
        },
        {
          id: 'sess_other',
          folderId: 'folder_empty',
          title: 'Unrelated Notes',
          status: 'idle',
          messages: [],
          messageCount: 0,
          mode: 'code',
          createdAt: 3000,
          updatedAt: 3000,
        },
      ],
      currentSessionId: 'sess_default',
    });

    render(<LeftSidebar />);

    // Before search: collapsed folder's session is hidden, all folder headers are shown
    expect(screen.getByText('預設目錄')).toBeInTheDocument();
    expect(screen.getByText('收合目錄')).toBeInTheDocument();
    expect(screen.getByText('無關目錄')).toBeInTheDocument();
    expect(screen.queryByText('Target Auth Bugfix')).not.toBeInTheDocument();

    // Active search: matching collapsed folder auto-expands, non-matching folders are hidden
    const searchInput = screen.getByTestId('session-search-input');
    fireEvent.change(searchInput, { target: { value: 'Auth Bugfix' } });

    expect(screen.getByText('收合目錄')).toBeInTheDocument();
    expect(screen.getByText('Target Auth Bugfix')).toBeInTheDocument();
    expect(screen.queryByText('預設目錄')).not.toBeInTheDocument();
    expect(screen.queryByText('無關目錄')).not.toBeInTheDocument();
    expect(screen.queryByText('General Chat')).not.toBeInTheDocument();
    expect(screen.queryByText('Unrelated Notes')).not.toBeInTheDocument();

    // Clearing search restores original folder visibility and collapsed state
    fireEvent.click(screen.getByRole('button', { name: '清除搜尋' }));
    expect(screen.getByText('預設目錄')).toBeInTheDocument();
    expect(screen.getByText('收合目錄')).toBeInTheDocument();
    expect(screen.getByText('無關目錄')).toBeInTheDocument();
    expect(screen.queryByText('Target Auth Bugfix')).not.toBeInTheDocument();
  });
});
