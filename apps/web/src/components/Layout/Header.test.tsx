import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { Header } from './Header.js';
import { useAgentStore } from '../../store/useAgentStore.js';

describe('Header Component', () => {
  beforeEach(() => {
    useAgentStore.setState({
      connected: true,
      status: 'idle',
      selectedMode: 'code',
      selectedProvider: 'antigravity',
      selectedModel: 'gemini-3.7-flash',
      thinkingDepth: 'medium',
      availableModels: {
        antigravity: [
          { id: 'gemini-3.7-flash', name: 'Gemini 3.7 Flash' },
          { id: 'gemini-3.7-pro', name: 'Gemini 3.7 Pro' },
        ],
      },
      isLoadingModels: false,
      tokenUsage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
      workspaceInfo: { rootPath: '/test/workspace', totalFiles: 5, isGitRepo: true },
      folders: [{ id: 'f1', name: 'Main Workspace', path: '/test/workspace', createdAt: 0 }],
      activeFolderId: 'f1',
      isSettingsOpen: false,
      mcpApps: [],
      activeGlobalMcpAppId: null,
      activeWorkspaceView: 'chat',
    });
  });

  it('renders brand name, live status, and mode tabs', () => {
    render(<Header />);
    expect(screen.getByText('harni')).toBeInTheDocument();
    expect(screen.getByLabelText('harni logo')).toBeInTheDocument();
    expect(screen.queryByText('Coding Agent')).toBeNull();
    expect(screen.getByText('Live WS')).toBeInTheDocument();
    expect(screen.getByText('code')).toBeInTheDocument();
    expect(screen.getByText('ask')).toBeInTheDocument();
    expect(screen.queryByText('architect')).toBeNull();
    expect(screen.queryByText('test')).toBeNull();
  });

  it('switches agent mode when clicking a mode pill', () => {
    render(<Header />);
    const askBtn = screen.getByText('ask');
    fireEvent.click(askBtn);
    expect(useAgentStore.getState().selectedMode).toBe('ask');
  });

  it('displays status beacon when status changes', () => {
    act(() => { useAgentStore.setState({ status: 'thinking' }); });
    const { rerender } = render(<Header />);
    expect(screen.getByText('AI 思考與推理中...')).toBeInTheDocument();

    act(() => { useAgentStore.setState({ status: 'executing_tool' }); });
    rerender(<Header />);
    expect(screen.getByText('執行工具操作中')).toBeInTheDocument();

    act(() => { useAgentStore.setState({ status: 'testing' }); });
    rerender(<Header />);
    expect(screen.getByText('背景測試驗證中...')).toBeInTheDocument();
  });

  it('opens settings modal when clicking the settings button', () => {
    render(<Header />);
    const settingsBtn = screen.getByText('設定');
    fireEvent.click(settingsBtn);
    expect(useAgentStore.getState().isSettingsOpen).toBe(true);
  });

  it('filters out thinking depth suffixes and cleans model display names for antigravity provider', () => {
    act(() => {
      useAgentStore.setState({
        selectedProvider: 'antigravity',
        selectedModel: 'gemini-3.8-flash',
        availableModels: {
          antigravity: [
            { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
            { id: 'gemini-3.8-flash-high', name: 'Gemini 3.8 Flash (High)' },
            { id: 'gemini-3.8-flash-low', name: 'Gemini 3.8 Flash (Low)' },
            { id: 'gemini-3.8-pro-xhigh', name: 'Gemini 3.8 Pro (XHigh)' },
            { id: 'gemini-pro-orchestrator-v1', name: 'Gemini Pro Orchestrator V1' },
            { id: 'claude-sonnet-5-5:acp', name: 'Claude 3.5 Sonnet (ACP)' },
            { id: 'gpt-oss-120b-medium:acp', name: 'GPT-OSS 120B (ACP Mode)' },
          ],
        },
      });
    });

    render(<Header />);

    // gemini-3.8-flash-high, gemini-3.8-flash-low, gemini-3.8-pro-xhigh should be filtered out
    expect(screen.queryByRole('option', { name: 'Gemini 3.8 Flash (High)' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Gemini 3.8 Flash (Low)' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Gemini 3.8 Pro (XHigh)' })).toBeNull();

    // Cleaned display names & preserved orchestrator
    expect(screen.getByRole('option', { name: 'Gemini 3.8 Flash' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Gemini Pro Orchestrator V1' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Claude 3.5 Sonnet (ACP)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'GPT-OSS 120B (ACP)' })).toBeInTheDocument();
  });

  it('auto-corrects legacy selectedModel containing -(low|medium|high) to clean base model', () => {
    act(() => {
      useAgentStore.setState({
        selectedProvider: 'antigravity',
        selectedModel: 'gemini-3.8-flash-medium',
        availableModels: {
          antigravity: [
            { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
            { id: 'gemini-3.8-pro', name: 'Gemini 3.8 Pro' },
          ],
        },
      });
    });

    render(<Header />);

    expect(useAgentStore.getState().selectedModel).toBe('gemini-3.8-flash');
  });

  it('switches between chat and orchestrator views and displays active/pending badges', () => {
    act(() => {
      useAgentStore.setState({
        activeWorkspaceView: 'chat',
        sessions: [
          {
            id: 's1',
            title: 'Task 1',
            createdAt: 1,
            messageCount: 1,
            mode: 'code',
            status: 'thinking',
            pendingApproval: {
              id: 'tc1',
              name: 'run_command',
              arguments: { command: 'ls' },
              requiresApproval: true,
            },
          },
        ],
        subagents: {
          s1: [
            {
              id: 'sub1',
              parentId: 'main',
              sessionId: 's1',
              typeName: 'coder',
              role: 'Coder',
              prompt: 'work',
              status: 'running',
              depth: 1,
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        },
      });
    });

    render(<Header />);
    const viewSelect = screen.getByTestId('workspace-view-select') as HTMLSelectElement;
    expect(viewSelect.value).toBe('chat');
    expect(screen.getByRole('option', { name: '調度中心' })).toBeInTheDocument();
    // 1 active session + 1 running subagent = 2 active, 1 pending approval
    expect(screen.getByTestId('orchestrator-active-count')).toHaveTextContent('2');
    expect(screen.getByTestId('orchestrator-pending-count')).toHaveTextContent('1');

    fireEvent.change(viewSelect, { target: { value: 'orchestrator' } });
    expect(useAgentStore.getState().activeWorkspaceView).toBe('orchestrator');

    fireEvent.change(viewSelect, { target: { value: 'chat' } });
    expect(useAgentStore.getState().activeWorkspaceView).toBe('chat');
  });

  it('opens Command Palette when clicking the icon-only trigger button', () => {
    useAgentStore.setState({ isCommandPaletteOpen: false });
    render(<Header />);
    const trigger = screen.getByTestId('command-palette-trigger');
    expect(trigger).not.toHaveTextContent('⌘K');
    fireEvent.click(trigger);
    expect(useAgentStore.getState().isCommandPaletteOpen).toBe(true);
  });

  it('renders global MCP App option in view dropdown and switches activeWorkspaceView to mcp-app', () => {
    useAgentStore.setState({
      activeWorkspaceView: 'chat',
      mcpApps: [
        {
          id: 'agent-board:open_task_board',
          serverName: 'agent-board',
          toolName: 'open_task_board',
          qualifiedToolName: 'mcp__agent-board__open_task_board',
          title: 'Task Board',
          resourceUri: 'ui://board/index.html',
          entrypoints: [{ type: 'global', title: 'Task Board' }],
          hasGlobalEntrypoint: true,
          hasAuxPaneEntrypoint: false,
          globalTitle: 'Task Board',
        },
      ],
    });

    render(<Header />);
    const viewSelect = screen.getByTestId('workspace-view-select') as HTMLSelectElement;
    expect(viewSelect.value).toBe('chat');
    expect(screen.getByRole('option', { name: 'Task Board' })).toBeInTheDocument();
    fireEvent.change(viewSelect, { target: { value: 'mcp-app:agent-board:open_task_board' } });
    expect(useAgentStore.getState().activeWorkspaceView).toBe('mcp-app');
    expect(useAgentStore.getState().activeGlobalMcpAppId).toBe('agent-board:open_task_board');
  });
});
