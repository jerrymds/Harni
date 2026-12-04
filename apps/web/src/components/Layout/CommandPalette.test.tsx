import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { CommandPalette } from './CommandPalette.js';
import { useAgentStore } from '../../store/useAgentStore.js';

describe('CommandPalette Component', () => {
  beforeEach(() => {
    useAgentStore.setState({
      isCommandPaletteOpen: false,
      isDiffReviewOpen: false,
      isSettingsOpen: false,
      isDocumentViewerOpen: false,
      activeWorkspaceView: 'chat',
      selectedMode: 'code',
      selectedProvider: 'anthropic',
      selectedModel: 'claude-3-5-sonnet',
      availableModels: {
        anthropic: [
          { id: 'claude-3-5-sonnet', name: 'Claude 3.5 Sonnet' },
          { id: 'claude-3-7-sonnet', name: 'Claude 3.7 Sonnet' },
        ],
      },
      sessions: [
        {
          id: 'sess_1',
          folderId: 'f1',
          title: 'Auth Refactor',
          mode: 'code',
          pinned: true,
          createdAt: 1,
          messageCount: 0,
        },
        {
          id: 'sess_2',
          folderId: 'f1',
          title: 'Bug Fix',
          mode: 'ask',
          createdAt: 2,
          messageCount: 0,
        },
      ],
      currentSessionId: 'sess_1',
      folders: [{ id: 'f1', name: 'MainRepo', path: '/repo', createdAt: 1 }],
      branches: [
        { name: 'main', current: true },
        { name: 'feat/p1-ux', current: false },
      ],
      fileTree: [
        {
          name: 'src',
          path: 'src',
          type: 'directory',
          children: [{ name: 'index.ts', path: 'src/index.ts', type: 'file' }],
        },
      ],
    });
  });

  it('toggles open/close on Ctrl+K / Cmd+K and closes on Escape', () => {
    render(<CommandPalette />);
    expect(screen.queryByTestId('command-palette-overlay')).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.getByTestId('command-palette-overlay')).toBeInTheDocument();

    const input = screen.getByTestId('command-palette-input');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByTestId('command-palette-overlay')).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(screen.getByTestId('command-palette-overlay')).toBeInTheDocument();
  });

  it('filters commands across categories and executes via keyboard navigation and click', () => {
    const setModeSpy = vi.fn();
    const switchSessionSpy = vi.fn();
    const setModelSpy = vi.fn();
    const switchBranchSpy = vi.fn(async () => ({ success: true }));
    const openFileSpy = vi.fn();
    const setDiffReviewOpenSpy = vi.fn();

    useAgentStore.setState({
      isCommandPaletteOpen: true,
      setMode: setModeSpy,
      switchSession: switchSessionSpy,
      setModel: setModelSpy,
      switchBranch: switchBranchSpy,
      openFile: openFileSpy,
      setDiffReviewOpen: setDiffReviewOpenSpy,
    });

    render(<CommandPalette />);
    const input = screen.getByTestId('command-palette-input');

    // Search for Diff Review and execute with Enter
    fireEvent.change(input, { target: { value: 'Diff Review' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(setDiffReviewOpenSpy).toHaveBeenCalledWith(true);
    expect(useAgentStore.getState().isCommandPaletteOpen).toBe(false);

    // Reopen, search for branch, ArrowDown/Enter
    act(() => {
      useAgentStore.setState({ isCommandPaletteOpen: true });
    });
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: 'feat/p1-ux' },
    });
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Enter' });
    expect(switchBranchSpy).toHaveBeenCalledWith('feat/p1-ux');

    // Reopen, search for file and click
    act(() => {
      useAgentStore.setState({ isCommandPaletteOpen: true });
    });
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: 'index.ts' },
    });
    fireEvent.click(screen.getByRole('option', { name: /index\.ts/i }));
    expect(openFileSpy).toHaveBeenCalledWith('src/index.ts');
    expect(useAgentStore.getState().isDocumentViewerOpen).toBe(true);

    // Reopen, test ArrowDown + Enter on sessions
    act(() => {
      useAgentStore.setState({ isCommandPaletteOpen: true });
    });
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: 'Bug Fix' },
    });
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Enter' });
    expect(switchSessionSpy).toHaveBeenCalledWith('sess_2');

    // Reopen, test model switch
    act(() => {
      useAgentStore.setState({ isCommandPaletteOpen: true });
    });
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: 'Claude 3.7 Sonnet' },
    });
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Enter' });
    expect(setModelSpy).toHaveBeenCalledWith('claude-3-7-sonnet');
  });

  it('hides compact action and prevents calling compactSession while status is thinking', () => {
    const compactSessionSpy = vi.fn();

    useAgentStore.setState({
      isCommandPaletteOpen: true,
      status: 'thinking',
      compactSession: compactSessionSpy,
    });

    render(<CommandPalette />);
    expect(screen.queryByText('壓縮當前上下文 (Compact)')).not.toBeInTheDocument();

    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, { target: { value: 'Compact' } });
    expect(screen.getByText(/找不到符合/)).toBeInTheDocument();

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(compactSessionSpy).not.toHaveBeenCalled();

    // Becomes available again when status returns to idle
    act(() => {
      useAgentStore.setState({ status: 'idle' });
    });
    fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: '' } });
    const compactOption = screen.getByText('壓縮當前上下文 (Compact)');
    expect(compactOption).toBeInTheDocument();

    fireEvent.click(compactOption);
    expect(compactSessionSpy).toHaveBeenCalledTimes(1);
  });
});
