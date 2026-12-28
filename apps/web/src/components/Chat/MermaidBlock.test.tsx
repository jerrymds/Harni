import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { useAgentStore } from '../../store/useAgentStore.js';

const { initializeMock, renderMock } = vi.hoisted(() => ({
  initializeMock: vi.fn(),
  renderMock: vi.fn(),
}));

vi.mock('mermaid', () => ({
  default: {
    initialize: initializeMock,
    render: renderMock,
  },
}));

import { MermaidBlock, resetMermaidInitStateForTest } from './MermaidBlock.js';

describe('MermaidBlock Component', () => {
  beforeEach(() => {
    resetMermaidInitStateForTest();
    initializeMock.mockReset();
    renderMock.mockReset();
    renderMock.mockResolvedValue({ svg: '<svg data-testid="rendered-svg"><rect /></svg>' });
    useAgentStore.setState({ theme: 'light' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('lazy-loads mermaid, initializes with light/dark theme and strict securityLevel, and renders SVG', async () => {
    const { rerender } = render(<MermaidBlock code={'graph TD;\nA-->B;'} />);

    await waitFor(() => {
      expect(initializeMock).toHaveBeenCalledWith({
        startOnLoad: false,
        theme: 'default',
        securityLevel: 'strict',
      });
    });

    expect(renderMock).toHaveBeenCalledWith(expect.stringMatching(/^mermaid_/), 'graph TD;\nA-->B;');
    await waitFor(() => {
      expect(screen.getByTestId('rendered-svg')).toBeInTheDocument();
    });

    act(() => {
      useAgentStore.setState({ theme: 'charcoal' });
    });
    rerender(<MermaidBlock code={'graph TD;\nA-->B;'} />);

    await waitFor(() => {
      expect(initializeMock).toHaveBeenLastCalledWith({
        startOnLoad: false,
        theme: 'dark',
        securityLevel: 'strict',
      });
    });
  });

  it('supports zoom in, zoom out, bounds (50%-200%), and reset to 100%', async () => {
    render(<MermaidBlock code={'graph LR; A-->B;'} />);

    await waitFor(() => {
      expect(screen.getByTestId('mermaid-svg-wrapper')).toBeInTheDocument();
    });

    const wrapper = screen.getByTestId('mermaid-svg-wrapper');
    expect(wrapper).toHaveStyle({ transform: 'scale(1)' });

    const minusBtn = screen.getByTitle('縮小 (-25%)');
    const resetBtn = screen.getByTitle('重設縮放 (100%)');
    const plusBtn = screen.getByTitle('放大 (+25%)');

    fireEvent.click(plusBtn);
    expect(resetBtn).toHaveTextContent('125%');
    expect(wrapper).toHaveStyle({ transform: 'scale(1.25)' });

    // Click to max 200%
    fireEvent.click(plusBtn);
    fireEvent.click(plusBtn);
    fireEvent.click(plusBtn);
    expect(resetBtn).toHaveTextContent('200%');
    expect(plusBtn).toBeDisabled();

    // Reset to 100%
    fireEvent.click(resetBtn);
    expect(resetBtn).toHaveTextContent('100%');
    expect(wrapper).toHaveStyle({ transform: 'scale(1)' });

    // Click to min 50%
    fireEvent.click(minusBtn);
    fireEvent.click(minusBtn);
    expect(resetBtn).toHaveTextContent('50%');
    expect(minusBtn).toBeDisabled();
    expect(wrapper).toHaveStyle({ transform: 'scale(0.5)' });
  });

  it('toggles between diagram view and source view', async () => {
    render(<MermaidBlock code={'sequenceDiagram\nAlice->>Bob: Hi'} />);

    await waitFor(() => {
      expect(screen.getByTestId('rendered-svg')).toBeInTheDocument();
    });

    const toggleBtn = screen.getByTestId('mermaid-toggle-view');
    expect(toggleBtn).toHaveTextContent('原始碼');

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveTextContent('圖表');
    expect(screen.queryByTestId('mermaid-svg-wrapper')).not.toBeInTheDocument();
    expect(screen.getByText(/Alice->>Bob: Hi/)).toBeInTheDocument();
    expect(screen.queryByTitle('放大 (+25%)')).not.toBeInTheDocument();

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveTextContent('原始碼');
    expect(screen.getByTestId('rendered-svg')).toBeInTheDocument();
  });

  it('copies mermaid source and resets copied state after 1500ms', async () => {
    vi.useFakeTimers();
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const { unmount } = render(<MermaidBlock code={'graph TD; X-->Y;'} />);

    const copyBtn = screen.getByTitle('複製 Mermaid 語法');
    expect(copyBtn).toHaveTextContent('複製');

    fireEvent.click(copyBtn);
    expect(writeTextMock).toHaveBeenCalledWith('graph TD; X-->Y;');
    expect(copyBtn).toHaveTextContent('已複製');

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(copyBtn).toHaveTextContent('複製');

    // Unmount with pending timer should not throw
    fireEvent.click(copyBtn);
    unmount();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
  });

  it('downloads diagram.svg via Blob and revokes object URL', async () => {
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-svg');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    // Delay render so we can check disabled state first
    let resolveRender!: (val: { svg: string }) => void;
    renderMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRender = resolve;
        }),
    );

    render(<MermaidBlock code={'graph TD; A-->B;'} />);

    const downloadBtn = screen.getByTitle('下載 SVG 圖檔');
    expect(downloadBtn).toBeDisabled();

    await waitFor(() => {
      expect(renderMock).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      resolveRender({ svg: '<svg>ok</svg>' });
    });

    await waitFor(() => {
      expect(downloadBtn).not.toBeDisabled();
    });

    fireEvent.click(downloadBtn);
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    const blobArg = createObjectUrlSpy.mock.calls[0]?.[0];
    expect(blobArg).toBeInstanceOf(Blob);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-svg');

    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
    anchorClickSpy.mockRestore();
  });

  it('shows amber warning banner and source code on render failure', async () => {
    renderMock.mockRejectedValueOnce(new Error('Syntax error in graph'));

    render(<MermaidBlock code={'graph TD;\nA-->'} />);

    await waitFor(() => {
      expect(screen.getByTestId('mermaid-error-banner')).toBeInTheDocument();
    });

    expect(screen.getByText('無法渲染 Mermaid 圖表，已切換顯示原始碼')).toBeInTheDocument();
    expect(screen.getByText(/A-->/)).toBeInTheDocument();
    expect(screen.getByTestId('mermaid-toggle-view')).toBeDisabled();
    expect(screen.getByTitle('下載 SVG 圖檔')).toBeDisabled();
  });

  it('ignores stale render resolution after code changes', async () => {
    let resolveFirst!: (val: { svg: string }) => void;
    renderMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({ svg: '<svg data-testid="second-svg" />' });

    const { rerender } = render(<MermaidBlock code={'graph TD; A-->B;'} />);
    await waitFor(() => {
      expect(renderMock).toHaveBeenCalledTimes(1);
    });

    rerender(<MermaidBlock code={'graph TD; C-->D;'} />);

    await waitFor(() => {
      expect(screen.getByTestId('second-svg')).toBeInTheDocument();
    });

    await act(async () => {
      resolveFirst({ svg: '<svg data-testid="first-svg" />' });
    });

    expect(screen.queryByTestId('first-svg')).not.toBeInTheDocument();
    expect(screen.getByTestId('second-svg')).toBeInTheDocument();
  });

  it('initializes mermaid only once when two blocks mount simultaneously with the same theme', async () => {
    render(
      <div>
        <MermaidBlock code={'graph TD; A-->B;'} />
        <MermaidBlock code={'graph TD; C-->D;'} />
      </div>,
    );

    await waitFor(() => {
      expect(renderMock).toHaveBeenCalledTimes(2);
    });
    expect(initializeMock).toHaveBeenCalledTimes(1);
  });
});
