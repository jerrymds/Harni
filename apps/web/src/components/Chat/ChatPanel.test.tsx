import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import type { ChatMessage } from '@harni/types';
import { ChatPanel } from './ChatPanel.js';
import { useAgentStore } from '../../store/useAgentStore.js';

describe('ChatPanel Component - Image Paste and File Upload', () => {
  beforeEach(() => {
    useAgentStore.setState({
      currentSessionId: 'session_test',
      messages: [],
      status: 'idle',
      selectedMode: 'code',
      selectedProvider: 'cline',
      selectedModel: 'test-model',
      availableModels: { cline: [{ id: 'test-model', name: 'Test Model' }] },
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      autoApprove: false,
      checkpoints: [],
      branches: [],
      currentBranch: 'main',
      isLoadingBranches: false,
      isSwitchingBranch: false,
      workspaceInfo: { rootPath: '/test', totalFiles: 5, isGitRepo: true, branch: 'main' },
      activeWorktrees: {},
      isRevertingCheckpoint: false,
      worktreeIsolationEnabled: false,
      subagentsEnabled: true,
      strictOrchestration: false,
      contextWindow: 128000,
      modelContextWindows: {},
    });
  });

  it('renders "+" upload button below textarea', () => {
    render(<ChatPanel />);
    const uploadBtn = screen.getByRole('button', { name: '上傳檔案' });
    expect(uploadBtn).toBeInTheDocument();
    expect(uploadBtn).toHaveAttribute('title', expect.stringContaining('上傳檔案或圖片'));
  });

  it('triggers hidden file input when "+" upload button is clicked', () => {
    render(<ChatPanel />);
    const fileInput = screen.getByTestId('chat-file-input') as HTMLInputElement;
    const clickSpy = vi.spyOn(fileInput, 'click');

    const uploadBtn = screen.getByRole('button', { name: '上傳檔案' });
    fireEvent.click(uploadBtn);

    expect(clickSpy).toHaveBeenCalled();
  });

  it('adds attached file to preview when user selects a file', async () => {
    render(<ChatPanel />);
    const fileInput = screen.getByTestId('chat-file-input') as HTMLInputElement;

    const file = new File(['hello world content'], 'sample.txt', { type: 'text/plain' });

    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByText('sample.txt')).toBeInTheDocument();
    });

    // Check remove button works
    const removeBtn = screen.getByTitle('移除附件');
    expect(removeBtn).toBeInTheDocument();
    fireEvent.click(removeBtn);

    expect(screen.queryByText('sample.txt')).not.toBeInTheDocument();
  });

  it('handles pasting image data from clipboard', async () => {
    render(<ChatPanel />);
    const textarea = screen.getByPlaceholderText(/輸入指令、代碼重構要求或問題/);

    const imageFile = new File(['fake-image-bytes'], 'screenshot.png', { type: 'image/png' });
    const clipboardItem = {
      type: 'image/png',
      getAsFile: () => imageFile,
    };

    fireEvent.paste(textarea, {
      clipboardData: {
        items: [clipboardItem],
      },
    });

    await waitFor(() => {
      expect(screen.getByText('screenshot.png')).toBeInTheDocument();
    });
  });

  it('allows sending when there are attachments even if input text is empty', async () => {
    const sendPromptSpy = vi.fn();
    useAgentStore.setState({
      sendPrompt: sendPromptSpy,
    });

    render(<ChatPanel />);
    const fileInput = screen.getByTestId('chat-file-input') as HTMLInputElement;
    const file = new File(['code text'], 'test.ts', { type: 'text/plain' });

    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByText('test.ts')).toBeInTheDocument();
    });

    const sendBtn = screen.getByRole('button', { name: '發送' });
    expect(sendBtn).not.toBeDisabled();

    fireEvent.click(sendBtn);

    expect(sendPromptSpy).toHaveBeenCalledWith(
      '',
      undefined,
      expect.arrayContaining([
        expect.objectContaining({
          name: 'test.ts',
        }),
      ])
    );

    // After submit, attachment preview should be cleared
    expect(screen.queryByText('test.ts')).not.toBeInTheDocument();
  });

  it('renders branch dropdown trigger to the left of the send button', () => {
    useAgentStore.setState({
      currentBranch: 'main',
      branches: [{ name: 'main', current: true }],
    });

    render(<ChatPanel />);
    const branchTrigger = screen.getByTestId('branch-dropdown-trigger');
    const sendBtn = screen.getByRole('button', { name: '發送' });

    expect(branchTrigger).toBeInTheDocument();
    expect(sendBtn).toBeInTheDocument();
    expect(Boolean(branchTrigger.compareDocumentPosition(sendBtn) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(branchTrigger).toHaveTextContent('main');
  });

  it('renders and toggles strict orchestration quick button when subagents are enabled', () => {
    const { rerender } = render(<ChatPanel />);
    const toggleBtn = screen.getByRole('button', { name: '彈性調度' });
    expect(toggleBtn).toBeInTheDocument();

    fireEvent.click(toggleBtn);
    expect(useAgentStore.getState().strictOrchestration).toBe(true);
    expect(screen.getByRole('button', { name: '強制調度' })).toBeInTheDocument();

    useAgentStore.setState({ subagentsEnabled: false });
    rerender(<ChatPanel />);
    expect(screen.queryByRole('button', { name: '強制調度' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '彈性調度' })).not.toBeInTheDocument();
  });

  it('renders clean labels without emoji/English suffixes on autoApprove and subagents toggle buttons', () => {
    render(<ChatPanel />);

    const autoApproveBtn = screen.getByRole('button', { name: '手動審批' });
    expect(autoApproveBtn).toBeInTheDocument();
    expect(autoApproveBtn.textContent).toBe('手動審批');

    fireEvent.click(autoApproveBtn);
    expect(useAgentStore.getState().autoApprove).toBe(true);
    const autoApproveOnBtn = screen.getByRole('button', { name: '全自動審批' });
    expect(autoApproveOnBtn).toBeInTheDocument();
    expect(autoApproveOnBtn.textContent).toBe('全自動審批');

    const subagentsBtn = screen.getByRole('button', { name: 'Subagents 開啟' });
    expect(subagentsBtn).toBeInTheDocument();
    expect(subagentsBtn.textContent).toBe('Subagents 開啟');
  });

  it('toggles between Send and Stop buttons based on agent busy status and calls cancelTask', () => {
    const cancelTaskSpy = vi.fn();
    useAgentStore.setState({
      status: 'idle',
      cancelTask: cancelTaskSpy,
      currentBranch: 'main',
      branches: [{ name: 'main', current: true }],
    });

    const { rerender } = render(<ChatPanel />);

    // Idle state: Send is visible, Stop is not rendered
    expect(screen.getByRole('button', { name: '發送' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '停止' })).not.toBeInTheDocument();

    // Busy state ('thinking'): Send is hidden, Stop is rendered to the right of BranchDropdown
    useAgentStore.setState({ status: 'thinking' });
    rerender(<ChatPanel />);

    expect(screen.queryByRole('button', { name: '發送' })).not.toBeInTheDocument();
    const stopBtn = screen.getByRole('button', { name: '停止' });
    const branchTrigger = screen.getByTestId('branch-dropdown-trigger');
    expect(stopBtn).toBeInTheDocument();
    expect(Boolean(branchTrigger.compareDocumentPosition(stopBtn) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

    fireEvent.click(stopBtn);
    expect(cancelTaskSpy).toHaveBeenCalledTimes(1);

    // Busy state ('streaming'): Stop remains rendered and Send remains hidden
    useAgentStore.setState({ status: 'streaming' });
    rerender(<ChatPanel />);
    expect(screen.queryByRole('button', { name: '發送' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument();

    // Completed / idle state: Stop is hidden, Send is visible again
    useAgentStore.setState({ status: 'completed' });
    rerender(<ChatPanel />);
    expect(screen.queryByRole('button', { name: '停止' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '發送' })).toBeInTheDocument();

    useAgentStore.setState({ status: 'idle' });
    rerender(<ChatPanel />);
    expect(screen.queryByRole('button', { name: '停止' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '發送' })).toBeInTheDocument();
  });
});

describe('ChatPanel Component - Turn Anchor Rail & Navigation', () => {
  const originalScrollIntoView = Element.prototype.scrollIntoView;
  const originalScrollTo = Element.prototype.scrollTo;
  const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  const originalScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');

  const multiTurnMessages: ChatMessage[] = [
    {
      id: 'u1',
      role: 'user',
      content: '第一輪問題：請初始化設定檔',
      timestamp: new Date(2026, 0, 1, 10, 0).getTime(),
    },
    {
      id: 'a1',
      role: 'assistant',
      content: '已完成設定檔初始化。',
      timestamp: new Date(2026, 0, 1, 10, 1).getTime(),
    },
    {
      id: 'u2',
      role: 'user',
      content: '第二輪問題：執行單元測試',
      timestamp: new Date(2026, 0, 1, 10, 5).getTime(),
    },
    {
      id: 'a2',
      role: 'assistant',
      content: '所有測試皆已通過。',
      timestamp: new Date(2026, 0, 1, 10, 6).getTime(),
    },
    {
      id: 'u3',
      role: 'user',
      content: '第三輪問題：補充文件說明',
      timestamp: new Date(2026, 0, 1, 10, 10).getTime(),
    },
    {
      id: 'a3',
      role: 'assistant',
      content: 'README 已更新完畢。',
      timestamp: new Date(2026, 0, 1, 10, 11).getTime(),
    },
  ];

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.scrollTo = vi.fn();

    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      value: 1800,
    });

    useAgentStore.setState({
      currentSessionId: 'session_rail_test',
      messages: [],
      status: 'idle',
      selectedMode: 'code',
      selectedProvider: 'cline',
      selectedModel: 'test-model',
      availableModels: { cline: [{ id: 'test-model', name: 'Test Model' }] },
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      autoApprove: false,
      checkpoints: [],
      branches: [],
      currentBranch: 'main',
      isLoadingBranches: false,
      isSwitchingBranch: false,
      workspaceInfo: { rootPath: '/test', totalFiles: 5, isGitRepo: true, branch: 'main' },
      activeWorktrees: {},
      isRevertingCheckpoint: false,
      worktreeIsolationEnabled: false,
      subagentsEnabled: true,
      strictOrchestration: false,
      contextWindow: 128000,
      modelContextWindows: {},
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    Element.prototype.scrollIntoView = originalScrollIntoView;
    Element.prototype.scrollTo = originalScrollTo;
    if (originalClientHeight) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
    }
    if (originalOffsetHeight) {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
    }
    if (originalScrollHeight) {
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', originalScrollHeight);
    }
  });

  it('hides the turn anchor rail and scroll-to-bottom button on the welcome screen', () => {
    render(<ChatPanel />);
    expect(screen.queryByTestId('turn-anchor-rail')).not.toBeInTheDocument();
    expect(screen.queryByTestId('scroll-to-bottom-btn')).not.toBeInTheDocument();
  });

  it('renders multi-turn rail with tooltip preview on hover', () => {
    useAgentStore.setState({ messages: multiTurnMessages });
    render(<ChatPanel />);

    const rail = screen.getByTestId('turn-anchor-rail');
    expect(rail).toBeInTheDocument();

    const tick0 = screen.getByTestId('turn-anchor-tick-0');
    const tick1 = screen.getByTestId('turn-anchor-tick-1');
    const tick2 = screen.getByTestId('turn-anchor-tick-2');

    expect(tick0).toHaveAttribute('data-active', 'false');
    expect(tick1).toHaveAttribute('data-active', 'false');
    expect(tick2).toHaveAttribute('data-active', 'true');

    fireEvent.mouseEnter(tick1);
    const tooltip = screen.getByTestId('turn-anchor-tooltip');
    expect(tooltip).toHaveTextContent('#2');
    expect(tooltip).toHaveTextContent('第二輪問題：執行單元測試');
  });

  it('jumps to an earlier turn, highlights it, shows scroll-to-bottom button, and returns to bottom on click', () => {
    vi.useFakeTimers();
    useAgentStore.setState({ messages: multiTurnMessages });
    const { container } = render(<ChatPanel />);

    const tick0 = screen.getByTestId('turn-anchor-tick-0');
    const tick2 = screen.getByTestId('turn-anchor-tick-2');

    expect(screen.queryByTestId('scroll-to-bottom-btn')).not.toBeInTheDocument();

    fireEvent.click(tick0);

    expect(tick0).toHaveAttribute('data-active', 'true');
    expect(tick2).toHaveAttribute('data-active', 'false');

    const scrollBtn = screen.getByTestId('scroll-to-bottom-btn');
    expect(scrollBtn).toBeInTheDocument();
    expect(scrollBtn).toHaveTextContent('回到底部');

    // Verify highlight attribute on turn_u1
    const turnRow = container.querySelector('[data-turn-id="turn_u1"]');
    expect(turnRow).toBeInTheDocument();
    expect(turnRow).toHaveAttribute('data-turn-highlighted', 'true');

    // Highlight clears after 1200ms
    act(() => {
      vi.advanceTimersByTime(1250);
    });
    expect(turnRow).toHaveAttribute('data-turn-highlighted', 'false');

    // Clicking "回到底部" hides button and restores active turn to latest
    fireEvent.click(scrollBtn);
    expect(screen.queryByTestId('scroll-to-bottom-btn')).not.toBeInTheDocument();
    expect(tick2).toHaveAttribute('data-active', 'true');
    expect(Element.prototype.scrollTo).toHaveBeenCalled();
  });

  it('resets scrolled-up state when messages are cleared so new messages start at bottom', () => {
    useAgentStore.setState({ messages: multiTurnMessages });
    const { rerender } = render(<ChatPanel />);

    // Jump to first turn while scrolled up
    fireEvent.click(screen.getByTestId('turn-anchor-tick-0'));
    expect(screen.getByTestId('scroll-to-bottom-btn')).toBeInTheDocument();

    // Clear messages (turns.length === 0)
    act(() => {
      useAgentStore.setState({ messages: [] });
    });
    rerender(<ChatPanel />);
    expect(screen.queryByTestId('turn-anchor-rail')).not.toBeInTheDocument();
    expect(screen.queryByTestId('scroll-to-bottom-btn')).not.toBeInTheDocument();

    // New messages arrive afterward
    act(() => {
      useAgentStore.setState({
        messages: [
          {
            id: 'new_u1',
            role: 'user',
            content: '新對話輪次',
            timestamp: new Date(2026, 0, 1, 11, 0).getTime(),
          },
          {
            id: 'new_a1',
            role: 'assistant',
            content: '已開始新的對話。',
            timestamp: new Date(2026, 0, 1, 11, 1).getTime(),
          },
        ],
      });
    });
    rerender(<ChatPanel />);

    expect(screen.queryByTestId('scroll-to-bottom-btn')).not.toBeInTheDocument();
    expect(screen.getByTestId('turn-anchor-tick-0')).toHaveAttribute('data-active', 'true');
  });
});

describe('ChatPanel Component - /swarm Slash Command', () => {
  beforeEach(() => {
    useAgentStore.setState({
      currentSessionId: 'session_swarm_cmd',
      messages: [],
      status: 'idle',
      selectedMode: 'code',
      selectedProvider: 'cline',
      selectedModel: 'test-model',
      availableModels: { cline: [{ id: 'test-model', name: 'Test Model' }] },
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      autoApprove: false,
      checkpoints: [],
      branches: [],
      currentBranch: 'main',
      isLoadingBranches: false,
      isSwitchingBranch: false,
      workspaceInfo: { rootPath: '/test', totalFiles: 5, isGitRepo: true, branch: 'main' },
      activeWorktrees: {},
      isRevertingCheckpoint: false,
      worktreeIsolationEnabled: false,
      subagentsEnabled: false,
      strictOrchestration: false,
      contextWindow: 128000,
      modelContextWindows: {},
    });
  });

  it('shows /swarm slash-command palette when typing "/" and inserts "/swarm " on click or Tab/Enter', () => {
    render(<ChatPanel />);
    const textarea = screen.getByPlaceholderText(/輸入指令、代碼重構要求或問題/) as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: '/' } });
    const palette = screen.getByTestId('slash-command-palette');
    expect(palette).toBeInTheDocument();
    expect(palette).toHaveTextContent('/swarm');
    expect(palette).toHaveTextContent('啟動多代理人 Swarm 協作團隊');

    // Tab inserts "/swarm " and closes palette
    fireEvent.keyDown(textarea, { key: 'Tab' });
    expect(textarea.value).toBe('/swarm ');
    expect(screen.queryByTestId('slash-command-palette')).not.toBeInTheDocument();
    expect(screen.getByTestId('swarm-mode-badge')).toBeInTheDocument();

    // Clicking option also inserts "/swarm "
    fireEvent.change(textarea, { target: { value: '/sw' } });
    expect(screen.getByTestId('slash-command-palette')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: /\/swarm/i }));
    expect(textarea.value).toBe('/swarm ');
  });

  it('automatically passes subagentsEnabled: true when sending a /swarm prompt (case-insensitive)', () => {
    const sendPromptSpy = vi.fn();
    useAgentStore.setState({
      sendPrompt: sendPromptSpy,
      subagentsEnabled: false,
    });

    render(<ChatPanel />);
    const textarea = screen.getByPlaceholderText(/輸入指令、代碼重構要求或問題/);

    fireEvent.change(textarea, { target: { value: '/SWARM Refactor auth module' } });
    expect(screen.getByTestId('swarm-mode-badge')).toBeInTheDocument();

    fireEvent.keyDown(textarea, { key: 'Enter' });

    expect(sendPromptSpy).toHaveBeenCalledWith(
      '/SWARM Refactor auth module',
      undefined,
      [],
      { subagentsEnabled: true },
    );
  });
});

describe('ChatPanel Component - Internal Reactive Wakeup Filtering', () => {
  const originalScrollIntoView = Element.prototype.scrollIntoView;
  const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  const originalScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      value: 1200,
    });

    useAgentStore.setState({
      currentSessionId: 'session_wakeup_test',
      messages: [],
      status: 'idle',
      selectedMode: 'code',
      selectedProvider: 'cline',
      selectedModel: 'test-model',
      availableModels: { cline: [{ id: 'test-model', name: 'Test Model' }] },
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      autoApprove: false,
      checkpoints: [],
      branches: [],
      currentBranch: 'main',
      isLoadingBranches: false,
      isSwitchingBranch: false,
      workspaceInfo: { rootPath: '/test', totalFiles: 5, isGitRepo: true, branch: 'main' },
      activeWorktrees: {},
      isRevertingCheckpoint: false,
      worktreeIsolationEnabled: false,
      subagentsEnabled: true,
      strictOrchestration: false,
      contextWindow: 128000,
      modelContextWindows: {},
    });
  });

  afterEach(() => {
    Element.prototype.scrollIntoView = originalScrollIntoView;
    if (originalClientHeight) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
    }
    if (originalOffsetHeight) {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
    }
    if (originalScrollHeight) {
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', originalScrollHeight);
    }
  });

  it('hides internal wakeup user message from chat stream and TurnAnchorRail while still rendering finalAssistantMessage', () => {
    const messages: ChatMessage[] = [
      {
        id: 'u_normal_1',
        role: 'user',
        content: '請協調 Swarm 完成 UI 精簡',
        timestamp: new Date(2026, 0, 1, 12, 0).getTime(),
      },
      {
        id: 'a_normal_1',
        role: 'assistant',
        content: '已分派任務給 ui-trim 子代理人。',
        timestamp: new Date(2026, 0, 1, 12, 1).getTime(),
      },
      {
        id: 'msg_wakeup_1',
        role: 'user',
        content: '[SYSTEM_NOTIFICATION — Reactive Wakeup]\nSwarm worker @ui-trim posted #26 [done].',
        timestamp: new Date(2026, 0, 1, 12, 2).getTime(),
      },
      {
        id: 'a_wakeup_1',
        role: 'assistant',
        content: 'Swarm 任務已完成並通過驗證。',
        timestamp: new Date(2026, 0, 1, 12, 3).getTime(),
      },
    ];

    useAgentStore.setState({ messages });
    render(<ChatPanel />);

    // Normal user prompt and both assistant replies are rendered
    expect(screen.getByText('請協調 Swarm 完成 UI 精簡')).toBeInTheDocument();
    expect(screen.getByText('已分派任務給 ui-trim 子代理人。')).toBeInTheDocument();
    expect(screen.getByText('Swarm 任務已完成並通過驗證。')).toBeInTheDocument();

    // Internal wakeup prompt is hidden from main chat stream
    expect(screen.queryByText(/\[SYSTEM_NOTIFICATION — Reactive Wakeup\]/)).not.toBeInTheDocument();

    // TurnAnchorRail only shows the non-wakeup turn (tick 0), never the wakeup turn (tick 1)
    expect(screen.getByTestId('turn-anchor-tick-0')).toBeInTheDocument();
    expect(screen.queryByTestId('turn-anchor-tick-1')).not.toBeInTheDocument();
  });
});

describe('ChatPanel Component - @ File Mention & Expanded / Slash Commands', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAgentStore.setState({
      currentSessionId: 'session_mentions_test',
      messages: [],
      status: 'idle',
      selectedMode: 'code',
      selectedProvider: 'cline',
      selectedModel: 'test-model',
      availableModels: { cline: [{ id: 'test-model', name: 'Test Model' }] },
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      autoApprove: false,
      checkpoints: [],
      branches: [],
      currentBranch: 'main',
      isLoadingBranches: false,
      isSwitchingBranch: false,
      workspaceInfo: { rootPath: '/test', totalFiles: 5, isGitRepo: true, branch: 'main' },
      activeWorktrees: {},
      isRevertingCheckpoint: false,
      worktreeIsolationEnabled: false,
      subagentsEnabled: true,
      strictOrchestration: false,
      contextWindow: 128000,
      modelContextWindows: {},
      fileTree: [
        {
          name: 'src',
          path: 'src',
          type: 'directory',
          children: [
            { name: 'app.ts', path: 'src/app.ts', type: 'file' },
            { name: 'utils.ts', path: 'src/utils.ts', type: 'file' },
          ],
        },
        { name: 'README.md', path: 'README.md', type: 'file' },
      ],
      skills: [
        {
          name: 'custom-audit',
          description: '審查指定程式碼模組',
          instructions: 'audit steps',
        },
      ],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens @ mention palette, inserts context chip on selection, passes contextFiles on submit, and supports chip removal', async () => {
    const sendPromptSpy = vi.fn();
    useAgentStore.setState({ sendPrompt: sendPromptSpy });

    render(<ChatPanel />);
    const textarea = screen.getByPlaceholderText(/輸入指令、代碼重構要求或問題/) as HTMLTextAreaElement;

    fireEvent.change(textarea, {
      target: { value: 'inspect @app', selectionStart: 12 },
    });

    const palette = screen.getByTestId('at-mention-palette');
    expect(palette).toBeInTheDocument();
    expect(palette).toHaveTextContent('src/app.ts');

    fireEvent.keyDown(textarea, { key: 'Enter' });

    expect(screen.queryByTestId('at-mention-palette')).not.toBeInTheDocument();
    expect(textarea.value).toBe('inspect ');
    const chips = screen.getAllByTestId('referenced-file-chip');
    expect(chips).toHaveLength(1);
    expect(chips[0]).toHaveAttribute('title', 'src/app.ts');

    // Add second file and remove it via X button
    fireEvent.change(textarea, {
      target: { value: 'inspect @README', selectionStart: 15 },
    });
    expect(screen.getByTestId('at-mention-palette')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: /README\.md/i }));
    expect(screen.getAllByTestId('referenced-file-chip')).toHaveLength(2);

    const removeReadmeBtn = screen.getByRole('button', { name: '移除參照檔案 README.md' });
    fireEvent.click(removeReadmeBtn);
    expect(screen.getAllByTestId('referenced-file-chip')).toHaveLength(1);

    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(sendPromptSpy).toHaveBeenCalledWith('inspect ', ['src/app.ts'], []);
    expect(screen.queryAllByTestId('referenced-file-chip')).toHaveLength(0);
  });

  it('executes /compact, /clear, /code, /ask, /memory and inserts dynamic skill prompts via slash palette', () => {
    const compactSpy = vi.fn();
    const clearSpy = vi.fn();
    const setModeSpy = vi.fn();
    const openSettingsTabSpy = vi.fn();

    useAgentStore.setState({
      compactSession: compactSpy,
      clearMessages: clearSpy,
      setMode: setModeSpy,
      openSettingsTab: openSettingsTabSpy,
    });

    render(<ChatPanel />);
    const textarea = screen.getByPlaceholderText(/輸入指令、代碼重構要求或問題/) as HTMLTextAreaElement;

    // /compact
    fireEvent.change(textarea, { target: { value: '/comp' } });
    expect(screen.getByTestId('slash-command-palette')).toHaveTextContent('/compact');
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(compactSpy).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe('');

    // /clear
    fireEvent.change(textarea, { target: { value: '/cl' } });
    fireEvent.keyDown(textarea, { key: 'Tab' });
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe('');

    // /ask & /code
    fireEvent.change(textarea, { target: { value: '/ask' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(setModeSpy).toHaveBeenCalledWith('ask');

    fireEvent.change(textarea, { target: { value: '/co' } });
    // First match for /co is /compact, ArrowDown moves to /code
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(setModeSpy).toHaveBeenCalledWith('code');

    // /memory
    fireEvent.change(textarea, { target: { value: '/mem' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(openSettingsTabSpy).toHaveBeenCalledWith('memory');

    // Dynamic skill
    fireEvent.change(textarea, { target: { value: '/custom' } });
    const palette = screen.getByTestId('slash-command-palette');
    expect(palette).toHaveTextContent('/custom-audit');
    expect(palette).toHaveTextContent('Skill');
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toContain('custom-audit');
  });
});

describe('ChatPanel Component - Follow-up Queue & Diff Review Trigger', () => {
  beforeEach(() => {
    useAgentStore.setState({
      currentSessionId: 'session_queue_test',
      messages: [],
      status: 'thinking',
      selectedMode: 'code',
      selectedProvider: 'cline',
      selectedModel: 'test-model',
      availableModels: { cline: [{ id: 'test-model', name: 'Test Model' }] },
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      autoApprove: false,
      checkpoints: [],
      branches: [],
      currentBranch: 'main',
      isLoadingBranches: false,
      isSwitchingBranch: false,
      workspaceInfo: { rootPath: '/test', totalFiles: 5, isGitRepo: true, branch: 'main' },
      activeWorktrees: {},
      isRevertingCheckpoint: false,
      worktreeIsolationEnabled: false,
      subagentsEnabled: true,
      strictOrchestration: false,
      contextWindow: 128000,
      modelContextWindows: {},
      queuedPrompts: {},
      isDiffReviewOpen: false,
    });
  });

  it('keeps textarea editable when busy, queues follow-up messages, and supports edit/remove/clear', () => {
    render(<ChatPanel />);
    const textarea = screen.getByPlaceholderText(/Agent 執行中 — 輸入後續指示可加入排隊佇列/) as HTMLTextAreaElement;
    expect(textarea).not.toBeDisabled();

    // Enqueue first message via Enter
    fireEvent.change(textarea, { target: { value: 'Follow-up step 1' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toBe('');

    // Enqueue second message via button click
    fireEvent.change(textarea, { target: { value: 'Follow-up step 2' } });
    fireEvent.click(screen.getByRole('button', { name: '加入佇列' }));

    const queuePanel = screen.getByTestId('followup-queue-panel');
    expect(queuePanel).toHaveTextContent('後續排隊佇列 (2)');
    expect(queuePanel).toHaveTextContent('Follow-up step 1');
    expect(queuePanel).toHaveTextContent('Follow-up step 2');

    // Inline edit first item
    const editButtons = screen.getAllByRole('button', { name: '編輯排隊訊息' });
    fireEvent.click(editButtons[0]!);
    const editInput = screen.getByDisplayValue('Follow-up step 1');
    fireEvent.change(editInput, { target: { value: 'Follow-up step 1 edited' } });
    fireEvent.keyDown(editInput, { key: 'Enter' });
    expect(queuePanel).toHaveTextContent('Follow-up step 1 edited');

    // Remove first item
    const removeButtons = screen.getAllByRole('button', { name: '移除排隊項目' });
    fireEvent.click(removeButtons[0]!);
    expect(queuePanel).toHaveTextContent('後續排隊佇列 (1)');
    expect(queuePanel).not.toHaveTextContent('Follow-up step 1 edited');

    // Clear remaining queue
    fireEvent.click(screen.getByRole('button', { name: '清空佇列' }));
    expect(screen.queryByTestId('followup-queue-panel')).not.toBeInTheDocument();
  });

  it('opens Diff Review panel when clicking 變更總覽 in ChatHeaderBar', () => {
    render(<ChatPanel />);
    const btn = screen.getByTestId('diff-review-trigger-btn');
    fireEvent.click(btn);
    expect(useAgentStore.getState().isDiffReviewOpen).toBe(true);
  });

  it('renders CheckpointTimelineDropdown in ChatHeaderBar when session has checkpoints and triggers rollbackCheckpoint', () => {
    const rollbackMock = vi.fn().mockResolvedValue(true);
    useAgentStore.setState({
      status: 'idle',
      currentSessionId: 'session_test',
      rollbackCheckpoint: rollbackMock,
      checkpoints: [
        {
          id: 'ckpt_header_1',
          sessionId: 'session_test',
          createdAt: 1700000000000,
          description: 'Header snapshot',
          commitHash: '1234567890',
          isWorktree: false,
          filesCount: 2,
        },
      ],
    });

    render(<ChatPanel />);
    const trigger = screen.getByTestId('checkpoint-timeline-trigger');
    expect(trigger).toHaveTextContent('還原快照 (1)');

    fireEvent.click(trigger);
    expect(screen.getByTestId('checkpoint-timeline-menu')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '還原' }));
    fireEvent.click(screen.getByRole('button', { name: '確認還原' }));

    expect(rollbackMock).toHaveBeenCalledWith('session_test', 'ckpt_header_1');
  });
});
