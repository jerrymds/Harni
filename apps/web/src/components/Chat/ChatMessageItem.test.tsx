import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ChatMessage } from '@harni/types';
import { useAgentStore } from '../../store/useAgentStore.js';

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn().mockResolvedValue({ svg: '<svg data-testid="chat-mermaid-svg" />' }),
  },
}));

import { ChatMessageItem, safeUrlTransform } from './ChatMessageItem.js';

describe('ChatMessageItem Component', () => {
  beforeEach(() => {
    useAgentStore.setState({
      status: 'idle',
      currentSessionId: 'sess_msg_test',
      checkpoints: [],
    });
  });
  it('renders user message correctly', () => {
    const userMsg: ChatMessage = {
      id: 'msg_user_1',
      role: 'user',
      content: 'Please refactor this TypeScript code',
      timestamp: Date.now(),
    };

    render(<ChatMessageItem msg={userMsg} />);
    expect(screen.getByText('You')).toBeInTheDocument();
    expect(screen.getByText('Please refactor this TypeScript code')).toBeInTheDocument();

    // Check for copy button
    expect(screen.getByTitle('複製此回答內容')).toBeInTheDocument();
  });

  it('renders assistant message with markdown content', () => {
    const assistantMsg: ChatMessage = {
      id: 'msg_asst_1',
      role: 'assistant',
      content: 'Here is the **solution** for your code.',
      timestamp: Date.now(),
    };

    render(<ChatMessageItem msg={assistantMsg} />);
    expect(screen.getByText('Coding Agent')).toBeInTheDocument();
    expect(screen.getByText(/Here is the/)).toBeInTheDocument();
    expect(screen.getByText('solution')).toBeInTheDocument();
  });

  it('renders assistant thinking accordion when thinking is present', () => {
    const thinkingMsg: ChatMessage = {
      id: 'msg_asst_think',
      role: 'assistant',
      content: 'Done thinking.',
      thinking: 'Analyzing AST nodes and type definitions...',
      timestamp: Date.now(),
    };

    render(<ChatMessageItem msg={thinkingMsg} />);
    expect(screen.getByText(/AI 推理過程/)).toBeInTheDocument();
  });

  it('renders RateLimitCard when message has rateLimitInfo', () => {
    const rateLimitMsg: ChatMessage = {
      id: 'msg_asst_ratelimit_1',
      role: 'assistant',
      content: '### ⚠️ 觸發 API 頻率限制 (Rate Limit / HTTP 429)\n\n請稍候 25 秒再試。',
      rateLimitInfo: {
        isRateLimit: true,
        limitType: 'TPM',
        model: 'gemini-3.8-pro',
        retryAfter: '25s',
      },
      timestamp: Date.now(),
    };

    render(<ChatMessageItem msg={rateLimitMsg} />);
    expect(screen.getByTestId('rate-limit-card')).toBeInTheDocument();
    expect(screen.getByText('API 頻率配額限制 (Rate Limit)')).toBeInTheDocument();
    expect(screen.getByText('HTTP 429')).toBeInTheDocument();
    expect(screen.getByText('TPM 超標 (Tokens/min)')).toBeInTheDocument();
    expect(screen.getByText('模型：gemini-3.8-pro')).toBeInTheDocument();
    expect(screen.getByText('建議等待: 25s')).toBeInTheDocument();
    expect(screen.getByText(/請稍候 25 秒再試/)).toBeInTheDocument();
  });

  it('renders RateLimitCard automatically when assistant content mentions rate limit 429 and RPM', () => {
    const autoDetectMsg: ChatMessage = {
      id: 'msg_asst_ratelimit_2',
      role: 'assistant',
      content: '觸發 API 頻率限制 (Rate Limit / HTTP 429) RPM 超標，請切換至 gemini-3.8-flash。',
      timestamp: Date.now(),
    };

    render(<ChatMessageItem msg={autoDetectMsg} />);
    expect(screen.getByTestId('rate-limit-card')).toBeInTheDocument();
    expect(screen.getByText('HTTP 429')).toBeInTheDocument();
    expect(screen.getByText('RPM 超標 (Requests/min)')).toBeInTheDocument();
    expect(screen.getByText('模型服務')).toBeInTheDocument();
    expect(screen.queryByText(/Google Gemini 模型服務/)).not.toBeInTheDocument();
  });

  it('renders RateLimitCard with dynamic custom model and without Gemini mentions', () => {
    const customModelMsg: ChatMessage = {
      id: 'msg_asst_ratelimit_claude',
      role: 'assistant',
      content: '### ⚠️ 觸發 API 頻率限制 (Rate Limit / HTTP 429)\n\n串接模型 **claude-3-5-sonnet** 遇到頻率限制',
      rateLimitInfo: {
        isRateLimit: true,
        limitType: 'RPM',
        model: 'claude-3-5-sonnet',
        provider: 'Anthropic',
        retryAfter: '10s',
      },
      timestamp: Date.now(),
    };

    render(<ChatMessageItem msg={customModelMsg} />);
    expect(screen.getByTestId('rate-limit-card')).toBeInTheDocument();
    expect(screen.getByText('模型：claude-3-5-sonnet')).toBeInTheDocument();
    expect(screen.queryByText(/Google Gemini/)).not.toBeInTheDocument();
  });

  it('does NOT render RateLimitCard when assistant message discusses 429, quota, or tool calls', () => {
    const normalDiscussionMsg: ChatMessage = {
      id: 'msg_asst_normal_tool',
      role: 'assistant',
      content:
        'Calling tool: replace_file_content\n\n- **並發控制與 429 指數退避重試 (P1-1 & P1-2)**\n- 檢查 API quota 與 TPM 限制',
      timestamp: Date.now(),
    };

    render(<ChatMessageItem msg={normalDiscussionMsg} />);
    expect(screen.queryByTestId('rate-limit-card')).not.toBeInTheDocument();
    expect(screen.getByText(/429 指數退避重試/)).toBeInTheDocument();
  });

  it('correctly extracts retryAfter without false matching (e.g. P1 from retry tags)', () => {
    const validRetryMsg: ChatMessage = {
      id: 'msg_asst_ratelimit_retry_valid',
      role: 'assistant',
      content:
        '### ⚠️ 觸發 API 頻率限制 (Rate Limit / HTTP 429)\n\n建議等待時間：45s\n請於重試 (P1-1) 流程結束後再次確認。',
      rateLimitInfo: {
        isRateLimit: true,
      },
      timestamp: Date.now(),
    };

    const { unmount } = render(<ChatMessageItem msg={validRetryMsg} />);
    expect(screen.getByTestId('rate-limit-card')).toBeInTheDocument();
    expect(screen.getByText('建議等待: 45s')).toBeInTheDocument();
    expect(screen.queryByText('建議等待: P1')).not.toBeInTheDocument();
    unmount();

    const noRetryTimeMsg: ChatMessage = {
      id: 'msg_asst_ratelimit_retry_none',
      role: 'assistant',
      content:
        '### ⚠️ 觸發 API 頻率限制 (Rate Limit / HTTP 429)\n\n執行重試 (P1-1 & P1-2) 策略中。',
      rateLimitInfo: {
        isRateLimit: true,
      },
      timestamp: Date.now(),
    };

    render(<ChatMessageItem msg={noRetryTimeMsg} />);
    expect(screen.getByTestId('rate-limit-card')).toBeInTheDocument();
    expect(screen.queryByText(/建議等待:/)).not.toBeInTheDocument();
  });

  it('renders user message with image attachments and opens lightbox preview on click', () => {
    const userMsgWithImage: ChatMessage = {
      id: 'msg_user_img_1',
      role: 'user',
      content: '請分析這張圖的架構',
      attachments: [
        {
          id: 'att_1',
          name: 'architecture.png',
          size: 15360,
          type: 'image/png',
          dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        },
      ],
      timestamp: Date.now(),
    };

    render(<ChatMessageItem msg={userMsgWithImage} />);
    expect(screen.getByText('請分析這張圖的架構')).toBeInTheDocument();
    
    // Check image thumbnail is rendered
    const imgThumbnail = screen.getByAltText('architecture.png');
    expect(imgThumbnail).toBeInTheDocument();

    // Click to open preview modal
    fireEvent.click(imgThumbnail);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTitle('關閉預覽')).toBeInTheDocument();
    expect(screen.getByAltText('預覽圖片')).toBeInTheDocument();

    // Press Escape to close preview modal
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Re-open and close via button
    fireEvent.click(imgThumbnail);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('關閉預覽'));
    expect(screen.queryByTitle('關閉預覽')).not.toBeInTheDocument();
  });

  it('renders user message with document file attachments showing file name and size', () => {
    const userMsgWithFile: ChatMessage = {
      id: 'msg_user_file_1',
      role: 'user',
      content: '請審查此說明文檔',
      attachments: [
        {
          id: 'att_2',
          name: 'SPEC.md',
          size: 2048,
          type: 'text/markdown',
          content: '# Spec content',
        },
      ],
      timestamp: Date.now(),
    };

    render(<ChatMessageItem msg={userMsgWithFile} />);
    expect(screen.getByText('SPEC.md')).toBeInTheDocument();
    expect(screen.getByText('2.0 KB')).toBeInTheDocument();
    expect(screen.getByText('請審查此說明文檔')).toBeInTheDocument();
  });

  it('handles clicking file links: opens file and document viewer without opening a new tab', () => {
    const mockOpenFile = vi.fn();
    const mockSetDocumentViewerOpen = vi.fn();
    useAgentStore.setState({
      openFile: mockOpenFile,
      setDocumentViewerOpen: mockSetDocumentViewerOpen,
    });

    const msgWithFileLinks: ChatMessage = {
      id: 'msg_links_1',
      role: 'assistant',
      content: 'Please check [App.tsx](file:///d:/Work/Project/Harni/apps/web/src/App.tsx#L10-L20) and [SPEC.md](SPEC.md).',
      timestamp: Date.now(),
    };

    render(<ChatMessageItem msg={msgWithFileLinks} />);

    const appLink = screen.getByText('App.tsx');
    expect(appLink).toBeInTheDocument();

    fireEvent.click(appLink);
    expect(mockOpenFile).toHaveBeenCalledWith('d:/Work/Project/Harni/apps/web/src/App.tsx');
    expect(mockSetDocumentViewerOpen).toHaveBeenCalledWith(true);

    const specLink = screen.getByText('SPEC.md');
    fireEvent.click(specLink);
    expect(mockOpenFile).toHaveBeenCalledWith('SPEC.md');
    expect(mockSetDocumentViewerOpen).toHaveBeenCalledWith(true);
  });

  it('keeps default target="_blank" behavior for external links', () => {
    const msgWithExternalLink: ChatMessage = {
      id: 'msg_links_2',
      role: 'assistant',
      content: 'Visit [GitHub](https://github.com/example/repo) for details.',
      timestamp: Date.now(),
    };

    render(<ChatMessageItem msg={msgWithExternalLink} />);

    const extLink = screen.getByText('GitHub');
    expect(extLink).toBeInTheDocument();
    expect(extLink).toHaveAttribute('href', 'https://github.com/example/repo');
    expect(extLink).toHaveAttribute('target', '_blank');
    expect(extLink).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('sanitizes dangerous URL schemes while preserving safe and relative links', () => {
    expect(safeUrlTransform('javascript:alert(1)')).toBe('');
    expect(safeUrlTransform('java\tscript:alert(1)')).toBe('');
    expect(safeUrlTransform('vbscript:msgbox(1)')).toBe('');
    expect(safeUrlTransform('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(safeUrlTransform('https://example.com/docs')).toBe('https://example.com/docs');
    expect(safeUrlTransform('file:///D:/Work/Project/Harni/README.md')).toBe(
      'file:///D:/Work/Project/Harni/README.md',
    );
    expect(safeUrlTransform('src/App.tsx')).toBe('src/App.tsx');
    expect(safeUrlTransform('#section-1')).toBe('#section-1');
  });

  it('renders MermaidBlock for mermaid fenced code blocks in assistant messages', async () => {
    const mermaidMsg: ChatMessage = {
      id: 'msg_mermaid_1',
      role: 'assistant',
      content: 'Here is the flow:\n\n```mermaid\ngraph TD;\nA-->B;\n```',
      timestamp: Date.now(),
    };

    render(<ChatMessageItem msg={mermaidMsg} />);

    expect(screen.getByTestId('mermaid-block')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('chat-mermaid-svg')).toBeInTheDocument();
    });
  });

  it('supports edit & resend with optional checkpoint rollback and fork session on user messages', async () => {
    const editMock = vi.fn().mockResolvedValue(undefined);
    const forkMock = vi.fn();

    useAgentStore.setState({
      status: 'idle',
      currentSessionId: 'sess_msg_test',
      checkpoints: [
        {
          id: 'ckpt_before',
          sessionId: 'sess_msg_test',
          createdAt: 1000,
          description: 'Before msg',
          commitHash: '1111111',
          isWorktree: false,
        },
        {
          id: 'ckpt_closest_after',
          sessionId: 'sess_msg_test',
          createdAt: 2100,
          description: 'Closest after msg',
          commitHash: '2222222',
          isWorktree: false,
        },
        {
          id: 'ckpt_later',
          sessionId: 'sess_msg_test',
          createdAt: 3500,
          description: 'Much later',
          commitHash: '3333333',
          isWorktree: false,
        },
      ],
      editAndResendFromMessage: editMock,
      forkSessionFromMessage: forkMock,
    });

    const userMsg: ChatMessage = {
      id: 'msg_user_edit_1',
      role: 'user',
      content: 'Original user prompt',
      timestamp: 2000,
    };

    render(<ChatMessageItem msg={userMsg} />);

    // Fork button triggers forkSessionFromMessage
    fireEvent.click(screen.getByTestId('fork-session-btn'));
    expect(forkMock).toHaveBeenCalledWith('msg_user_edit_1');

    // Open inline edit
    fireEvent.click(screen.getByTestId('edit-resend-btn'));
    const textarea = screen.getByTestId('edit-resend-textarea') as HTMLTextAreaElement;
    expect(textarea.value).toBe('Original user prompt');

    // Checkpoint select defaults to closest checkpoint at or just after msg.timestamp (ckpt_closest_after)
    const select = screen.getByTestId('edit-rollback-select') as HTMLSelectElement;
    expect(select.value).toBe('ckpt_closest_after');
    expect(select).toBeDisabled();

    // Cancel closes inline edit without calling editMock
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByTestId('edit-resend-form')).not.toBeInTheDocument();
    expect(editMock).not.toHaveBeenCalled();

    // Re-open, edit text, enable rollback, and save
    fireEvent.click(screen.getByTestId('edit-resend-btn'));
    fireEvent.change(screen.getByTestId('edit-resend-textarea'), {
      target: { value: 'Edited user prompt' },
    });
    fireEvent.click(screen.getByLabelText(/同時還原程式碼至快照/));
    expect(screen.getByTestId('edit-rollback-select')).not.toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '儲存並重送' }));

    await waitFor(() => {
      expect(editMock).toHaveBeenCalledWith('msg_user_edit_1', 'Edited user prompt', {
        rollbackCheckpointId: 'ckpt_closest_after',
      });
    });
  });

  it('disables edit/fork buttons when busy and hides them on internal wakeup messages', () => {
    useAgentStore.setState({ status: 'streaming' });

    const normalUserMsg: ChatMessage = {
      id: 'msg_user_busy',
      role: 'user',
      content: 'Busy turn',
      timestamp: Date.now(),
    };

    const { rerender } = render(<ChatMessageItem msg={normalUserMsg} />);
    expect(screen.getByTestId('edit-resend-btn')).toBeDisabled();
    expect(screen.getByTestId('fork-session-btn')).toBeDisabled();

    useAgentStore.setState({ status: 'idle' });
    const wakeupMsg: ChatMessage = {
      id: 'msg_wakeup_1',
      role: 'user',
      content: '[SYSTEM_NOTIFICATION — Reactive Wakeup] Timer fired',
      timestamp: Date.now(),
    };

    rerender(<ChatMessageItem msg={wakeupMsg} />);
    expect(screen.queryByTestId('edit-resend-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('fork-session-btn')).not.toBeInTheDocument();
  });
});
