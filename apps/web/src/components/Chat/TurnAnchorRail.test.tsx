import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TurnAnchorRail } from './TurnAnchorRail.js';
import type { TurnAnchorItem } from '../../utils/chatTurns.js';

const sampleAnchors: TurnAnchorItem[] = [
  {
    id: 'turn_1',
    turnIndex: 0,
    turnNumber: 1,
    label: '建立專案初始架構並安裝相依套件',
    timestamp: new Date(2026, 0, 1, 9, 5).getTime(),
    commandCount: 3,
    isFinished: true,
    hasError: false,
    attachmentCount: 2,
  },
  {
    id: 'turn_2',
    turnIndex: 1,
    turnNumber: 2,
    label: '執行測試並修復型別錯誤',
    timestamp: new Date(2026, 0, 1, 14, 30).getTime(),
    commandCount: 1,
    isFinished: true,
    hasError: true,
    attachmentCount: 0,
  },
  {
    id: 'turn_3',
    turnIndex: 2,
    turnNumber: 3,
    label: '[附件] diagram.png',
    timestamp: new Date(2026, 0, 1, 18, 45).getTime(),
    commandCount: 0,
    isFinished: false,
    hasError: false,
    attachmentCount: 1,
  },
];

describe('TurnAnchorRail', () => {
  it('returns null when anchors is empty', () => {
    const { container } = render(
      <TurnAnchorRail anchors={[]} activeTurnIndex={0} onJumpToTurn={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('turn-anchor-rail')).not.toBeInTheDocument();
  });

  it('renders ticks with proper active state and aria attributes', () => {
    render(
      <TurnAnchorRail anchors={sampleAnchors} activeTurnIndex={1} onJumpToTurn={vi.fn()} />,
    );

    const rail = screen.getByTestId('turn-anchor-rail');
    expect(rail).toHaveAttribute('aria-label', '對話輪次定位點');

    const tick0 = screen.getByTestId('turn-anchor-tick-0');
    const tick1 = screen.getByTestId('turn-anchor-tick-1');
    const tick2 = screen.getByTestId('turn-anchor-tick-2');

    expect(tick0).toHaveAttribute('data-active', 'false');
    expect(tick0).not.toHaveAttribute('aria-current');

    expect(tick1).toHaveAttribute('data-active', 'true');
    expect(tick1).toHaveAttribute('aria-current', 'location');
    expect(tick1).toHaveAttribute(
      'aria-label',
      '跳轉至第 2 輪對話：執行測試並修復型別錯誤',
    );

    expect(tick2).toHaveAttribute('data-active', 'false');

    const defaultInactiveBar = tick0.querySelector('span');
    expect(defaultInactiveBar).not.toBeNull();
    expect(defaultInactiveBar?.className).toContain('bg-ag-primary/35');
    expect(defaultInactiveBar?.className).toContain('group-hover:bg-ag-primary/70');
    expect(defaultInactiveBar?.className).not.toContain('bg-ag-textMuted/');

    const activeBar = tick1.querySelector('span');
    expect(activeBar).not.toBeNull();
    expect(activeBar?.className).toContain('bg-ag-primary');
    expect(activeBar?.className).toContain('shadow-glow-primary');
  });

  it('shows a single-point tooltip on hover with status badges, time, and attachment hint', () => {
    render(
      <TurnAnchorRail anchors={sampleAnchors} activeTurnIndex={0} onJumpToTurn={vi.fn()} />,
    );

    expect(screen.queryByTestId('turn-anchor-tooltip')).not.toBeInTheDocument();

    // Hover first tick (commands + attachments + HH:mm)
    const tick0 = screen.getByTestId('turn-anchor-tick-0');
    fireEvent.mouseEnter(tick0);

    const tooltip = screen.getByTestId('turn-anchor-tooltip');
    expect(tooltip).toHaveAttribute('role', 'tooltip');
    expect(tooltip).toHaveTextContent('#1');
    expect(tooltip).toHaveTextContent('3 指令');
    expect(tooltip).toHaveTextContent('09:05');
    expect(tooltip).toHaveTextContent('建立專案初始架構並安裝相依套件');
    expect(tooltip).toHaveTextContent('📎 2 個附件');

    // Hover second tick (error status)
    const tick1 = screen.getByTestId('turn-anchor-tick-1');
    fireEvent.mouseEnter(tick1);
    expect(screen.getAllByTestId('turn-anchor-tooltip')).toHaveLength(1);
    expect(screen.getByTestId('turn-anchor-tooltip')).toHaveTextContent('#2');
    expect(screen.getByTestId('turn-anchor-tooltip')).toHaveTextContent('有錯誤');
    expect(screen.getByTestId('turn-anchor-tooltip')).toHaveTextContent('14:30');

    // Hover third tick (running status, [附件] label should suppress redundant attachment hint)
    const tick2 = screen.getByTestId('turn-anchor-tick-2');
    fireEvent.mouseEnter(tick2);
    expect(screen.getByTestId('turn-anchor-tooltip')).toHaveTextContent('#3');
    expect(screen.getByTestId('turn-anchor-tooltip')).toHaveTextContent('執行中');
    expect(screen.getByTestId('turn-anchor-tooltip')).not.toHaveTextContent('📎');

    fireEvent.mouseLeave(tick2);
    expect(screen.queryByTestId('turn-anchor-tooltip')).not.toBeInTheDocument();
  });

  it('supports keyboard navigation (ArrowDown, ArrowUp, End, Home) and focus tooltip', () => {
    render(
      <TurnAnchorRail anchors={sampleAnchors} activeTurnIndex={0} onJumpToTurn={vi.fn()} />,
    );

    const tick0 = screen.getByTestId('turn-anchor-tick-0');
    const tick1 = screen.getByTestId('turn-anchor-tick-1');
    const tick2 = screen.getByTestId('turn-anchor-tick-2');

    fireEvent.focus(tick0);
    expect(screen.getByTestId('turn-anchor-tooltip')).toHaveTextContent('#1');

    fireEvent.keyDown(tick0, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(tick1);

    fireEvent.keyDown(tick1, { key: 'End' });
    expect(document.activeElement).toBe(tick2);

    fireEvent.keyDown(tick2, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(tick1);

    fireEvent.keyDown(tick1, { key: 'Home' });
    expect(document.activeElement).toBe(tick0);

    fireEvent.blur(tick0);
    expect(screen.queryByTestId('turn-anchor-tooltip')).not.toBeInTheDocument();
  });

  it('calls onJumpToTurn when a tick is clicked and clears tooltip if anchor disappears', () => {
    const onJumpToTurn = vi.fn();
    const { rerender } = render(
      <TurnAnchorRail anchors={sampleAnchors} activeTurnIndex={0} onJumpToTurn={onJumpToTurn} />,
    );

    const tick2 = screen.getByTestId('turn-anchor-tick-2');
    fireEvent.mouseEnter(tick2);
    expect(screen.getByTestId('turn-anchor-tooltip')).toHaveTextContent('#3');

    fireEvent.click(tick2);
    expect(onJumpToTurn).toHaveBeenCalledWith(2);

    rerender(
      <TurnAnchorRail
        anchors={sampleAnchors.slice(0, 2)}
        activeTurnIndex={0}
        onJumpToTurn={onJumpToTurn}
      />,
    );
    expect(screen.queryByTestId('turn-anchor-tooltip')).not.toBeInTheDocument();
  });
});
