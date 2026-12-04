import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import type { CheckpointInfo } from '@harni/types';
import { CheckpointTimelineDropdown } from './CheckpointTimelineDropdown.js';

describe('CheckpointTimelineDropdown Component', () => {
  const sampleCheckpoints: CheckpointInfo[] = [
    {
      id: 'ckpt_1',
      sessionId: 'sess_1',
      createdAt: 1700000000000,
      description: 'First checkpoint',
      commitHash: 'abc123456789',
      isWorktree: false,
      filesCount: 3,
    },
    {
      id: 'ckpt_2',
      sessionId: 'sess_1',
      createdAt: 1700000060000,
      description: '',
      commitHash: 'def987654321',
      isWorktree: false,
      filesCount: 0,
    },
  ];

  it('renders nothing when checkpoints array is empty', () => {
    const { container } = render(
      <CheckpointTimelineDropdown checkpoints={[]} isReverting={false} onRollback={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders trigger with checkpoint count and opens menu sorted newest first', () => {
    render(
      <CheckpointTimelineDropdown
        checkpoints={sampleCheckpoints}
        isReverting={false}
        onRollback={vi.fn()}
      />,
    );

    const trigger = screen.getByTestId('checkpoint-timeline-trigger');
    expect(trigger).toHaveTextContent('還原快照 (2)');

    fireEvent.click(trigger);

    const menu = screen.getByTestId('checkpoint-timeline-menu');
    expect(menu).toBeInTheDocument();

    // Newest first (ckpt_2 with fallback '任務快照' before ckpt_1 'First checkpoint')
    const descriptions = within(menu).getAllByText(/任務快照|First checkpoint/);
    expect(descriptions[0]).toHaveTextContent('任務快照');
    expect(descriptions[1]).toHaveTextContent('First checkpoint');

    // Short hashes and file count
    expect(within(menu).getByText('abc1234')).toBeInTheDocument();
    expect(within(menu).getByText('def9876')).toBeInTheDocument();
    expect(within(menu).getByText('3 個檔案')).toBeInTheDocument();
    expect(within(menu).queryByText('0 個檔案')).not.toBeInTheDocument();
  });

  it('requires two-step confirmation before calling onRollback and closes menu', () => {
    const onRollback = vi.fn();
    render(
      <CheckpointTimelineDropdown
        checkpoints={sampleCheckpoints}
        isReverting={false}
        onRollback={onRollback}
      />,
    );

    fireEvent.click(screen.getByTestId('checkpoint-timeline-trigger'));
    const menu = screen.getByTestId('checkpoint-timeline-menu');

    // Click first item's 還原 button (ckpt_2)
    const revertButtons = within(menu).getAllByRole('button', { name: '還原' });
    fireEvent.click(revertButtons[0]!);

    expect(within(menu).getByRole('button', { name: '確認還原' })).toBeInTheDocument();
    expect(within(menu).getByRole('button', { name: '取消' })).toBeInTheDocument();
    expect(onRollback).not.toHaveBeenCalled();

    // Cancel resets without closing or calling onRollback
    fireEvent.click(within(menu).getByRole('button', { name: '取消' }));
    expect(within(menu).queryByRole('button', { name: '確認還原' })).not.toBeInTheDocument();
    expect(onRollback).not.toHaveBeenCalled();

    // Click second item's 還原 button (ckpt_1) and confirm
    const revertButtonsAfter = within(menu).getAllByRole('button', { name: '還原' });
    fireEvent.click(revertButtonsAfter[1]!);
    fireEvent.click(within(menu).getByRole('button', { name: '確認還原' }));

    expect(onRollback).toHaveBeenCalledWith('ckpt_1');
    expect(screen.queryByTestId('checkpoint-timeline-menu')).not.toBeInTheDocument();
  });

  it('dismisses menu on Escape key and click outside', () => {
    render(
      <div>
        <div data-testid="outside">outside</div>
        <CheckpointTimelineDropdown
          checkpoints={sampleCheckpoints}
          isReverting={false}
          onRollback={vi.fn()}
        />
      </div>,
    );

    fireEvent.click(screen.getByTestId('checkpoint-timeline-trigger'));
    expect(screen.getByTestId('checkpoint-timeline-menu')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('checkpoint-timeline-menu')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('checkpoint-timeline-trigger'));
    expect(screen.getByTestId('checkpoint-timeline-menu')).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByTestId('outside'));
    expect(screen.queryByTestId('checkpoint-timeline-menu')).not.toBeInTheDocument();
  });

  it('shows reverting label and disables trigger when isReverting or disabled', () => {
    render(
      <CheckpointTimelineDropdown
        checkpoints={sampleCheckpoints}
        isReverting={true}
        onRollback={vi.fn()}
      />,
    );

    const trigger = screen.getByTestId('checkpoint-timeline-trigger');
    expect(trigger).toHaveTextContent('還原中...');
    expect(trigger).toBeDisabled();
  });
});
