import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { TurnAnchorItem } from '../../utils/chatTurns.js';
import { useI18n } from '../../i18n/useI18n.js';

export interface TurnAnchorRailProps {
  anchors: TurnAnchorItem[];
  activeTurnIndex: number;
  onJumpToTurn: (turnIndex: number) => void;
}

function formatAnchorTime(timestamp?: number): string {
  if (timestamp === undefined || !Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

function getTickBarClassName(isActive: boolean, anchor: TurnAnchorItem): string {
  if (isActive) {
    const pulse = !anchor.isFinished ? ' animate-pulse' : '';
    return `h-[3px] w-5 rounded-full bg-ag-primary shadow-glow-primary transition-all duration-200${pulse}`;
  }
  if (!anchor.isFinished) {
    return 'h-[2.5px] w-3 rounded-full bg-ag-primary/70 animate-pulse group-hover:w-4 group-hover:bg-ag-primary transition-all duration-200';
  }
  if (anchor.hasError) {
    return 'h-[2.5px] w-2.5 rounded-full bg-rose-400/75 group-hover:w-4 group-hover:bg-rose-500 transition-all duration-200';
  }
  return 'h-[2.5px] w-2.5 rounded-full bg-ag-primary/35 group-hover:w-4 group-hover:bg-ag-primary/70 transition-all duration-200';
}

export const TurnAnchorRail: React.FC<TurnAnchorRailProps> = memo(({
  anchors,
  activeTurnIndex,
  onJumpToTurn,
}) => {
  const railRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const tickRefs = useRef<Record<number, HTMLButtonElement | null>>({});

  const [hoveredTurnIndex, setHoveredTurnIndex] = useState<number | null>(null);
  const [tooltipTop, setTooltipTop] = useState<number>(10);
  const { t } = useI18n();

  const computeTooltipTop = useCallback((turnIndex: number, pos: number): number => {
    const railEl = railRef.current;
    const tickEl = tickRefs.current[turnIndex];
    if (!railEl || !tickEl) {
      return (pos + 0.5) * 20;
    }

    const railRect = railEl.getBoundingClientRect();
    const tickRect = tickEl.getBoundingClientRect();
    if (railRect.height === 0) {
      return (pos + 0.5) * 20;
    }

    const rawTop = tickRect.top - railRect.top + tickRect.height / 2;
    if (railRect.height > 48) {
      return Math.max(24, Math.min(railRect.height - 24, rawTop));
    }
    return rawTop;
  }, []);

  const handleActivateHover = useCallback(
    (turnIndex: number, pos: number) => {
      setTooltipTop(computeTooltipTop(turnIndex, pos));
      setHoveredTurnIndex(turnIndex);
    },
    [computeTooltipTop],
  );

  // Clear hovered index if the anchors list no longer contains it
  useEffect(() => {
    if (
      hoveredTurnIndex !== null &&
      !anchors.some((anchor) => anchor.turnIndex === hoveredTurnIndex)
    ) {
      setHoveredTurnIndex(null);
    }
  }, [anchors, hoveredTurnIndex]);

  // Keep active tick visible inside the scrollable rail list
  useEffect(() => {
    const el = tickRefs.current[activeTurnIndex];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [activeTurnIndex]);

  const handleTickKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, pos: number) => {
      if (anchors.length === 0) return;

      let targetPos: number | null = null;
      if (e.key === 'ArrowUp') {
        targetPos = Math.max(0, pos - 1);
      } else if (e.key === 'ArrowDown') {
        targetPos = Math.min(anchors.length - 1, pos + 1);
      } else if (e.key === 'Home') {
        targetPos = 0;
      } else if (e.key === 'End') {
        targetPos = anchors.length - 1;
      }

      if (targetPos !== null) {
        e.preventDefault();
        const targetAnchor = anchors[targetPos];
        if (targetAnchor) {
          tickRefs.current[targetAnchor.turnIndex]?.focus();
        }
      }
    },
    [anchors],
  );

  if (anchors.length === 0) {
    return null;
  }

  const hoveredAnchor =
    hoveredTurnIndex !== null
      ? anchors.find((anchor) => anchor.turnIndex === hoveredTurnIndex)
      : undefined;
  const formattedTime = hoveredAnchor ? formatAnchorTime(hoveredAnchor.timestamp) : '';

  return (
    <nav
      aria-label={t('chat.anchorRail.navAria')}
      data-testid="turn-anchor-rail"
      ref={railRef}
      className="pointer-events-auto absolute left-2 top-1/2 -translate-y-1/2 z-20 flex flex-col items-start select-none"
    >
      <div
        ref={listRef}
        onScroll={() => setHoveredTurnIndex(null)}
        onMouseLeave={() => setHoveredTurnIndex(null)}
        className="flex flex-col items-start gap-1 max-h-[65vh] overflow-y-auto py-1.5 px-1 rounded-full [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {anchors.map((anchor, pos) => {
          const isActive = anchor.turnIndex === activeTurnIndex;
          return (
            <button
              key={anchor.id}
              ref={(el) => {
                tickRefs.current[anchor.turnIndex] = el;
              }}
              type="button"
              data-testid={`turn-anchor-tick-${anchor.turnIndex}`}
              data-active={isActive ? 'true' : 'false'}
              aria-label={t('chat.anchorRail.jumpToTurnAria', {
                turnNumber: anchor.turnNumber,
                label: anchor.label,
              })}
              aria-current={isActive ? 'location' : undefined}
              onMouseEnter={() => handleActivateHover(anchor.turnIndex, pos)}
              onMouseLeave={() =>
                setHoveredTurnIndex((prev) => (prev === anchor.turnIndex ? null : prev))
              }
              onFocus={() => handleActivateHover(anchor.turnIndex, pos)}
              onBlur={() =>
                setHoveredTurnIndex((prev) => (prev === anchor.turnIndex ? null : prev))
              }
              onClick={() => onJumpToTurn(anchor.turnIndex)}
              onKeyDown={(e) => handleTickKeyDown(e, pos)}
              className="group relative flex h-4 w-7 items-center justify-start rounded-full px-1 cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-ag-primary"
            >
              <span className={getTickBarClassName(isActive, anchor)} />
            </button>
          );
        })}
      </div>

      {hoveredAnchor && (
        <div
          role="tooltip"
          data-testid="turn-anchor-tooltip"
          className="pointer-events-none absolute left-full ml-2 -translate-y-1/2 z-30 w-64 max-w-[260px] rounded-xl border border-ag-border bg-ag-elevated/95 px-3 py-2 text-left shadow-card backdrop-blur-md"
          style={{ top: `${tooltipTop}px` }}
        >
          <span
            aria-hidden="true"
            className="absolute -left-1 top-1/2 h-2 w-2 -translate-y-1/2 rotate-45 border-l border-b border-ag-border bg-ag-elevated/95"
          />

          <div className="flex items-center gap-1.5">
            <span className="font-mono text-[10px] font-semibold text-ag-primary bg-ag-primaryLight px-1.5 py-0.5 rounded-md">
              #{hoveredAnchor.turnNumber}
            </span>

            {!hoveredAnchor.isFinished ? (
              <span className="text-[10px] font-medium text-ag-primary">
                {t('chat.anchorRail.running')}
              </span>
            ) : hoveredAnchor.hasError ? (
              <span className="text-[10px] font-medium text-rose-500">
                {t('chat.anchorRail.hasError')}
              </span>
            ) : hoveredAnchor.commandCount > 0 ? (
              <span className="text-[10px] font-medium text-ag-textMuted">
                {t('chat.anchorRail.commandCount', { count: hoveredAnchor.commandCount })}
              </span>
            ) : null}

            {formattedTime && (
              <span className="text-[10px] font-mono text-ag-textMuted ml-auto">
                {formattedTime}
              </span>
            )}
          </div>

          <p className="mt-1 text-xs leading-snug text-ag-textPrimary line-clamp-2 break-words">
            {hoveredAnchor.label}
          </p>

          {hoveredAnchor.attachmentCount > 0 && !hoveredAnchor.label.startsWith('[附件]') && (
            <p className="mt-1 text-[10px] text-ag-textMuted">
              {t('chat.anchorRail.attachmentCount', { count: hoveredAnchor.attachmentCount })}
            </p>
          )}
        </div>
      )}
    </nav>
  );
});

TurnAnchorRail.displayName = 'TurnAnchorRail';
