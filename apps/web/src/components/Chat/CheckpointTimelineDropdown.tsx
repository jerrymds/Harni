import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, History, RotateCcw } from 'lucide-react';
import type { CheckpointInfo } from '@harni/types';
import { useI18n } from '../../i18n/useI18n.js';

export interface CheckpointTimelineDropdownProps {
  checkpoints: CheckpointInfo[];
  isReverting: boolean;
  disabled?: boolean;
  onRollback: (checkpointId: string) => void;
}

function formatCheckpointTime(timestamp: number, locale: string): string {
  try {
    const intlLocale = locale === 'en' ? 'en-US' : locale;
    return new Date(timestamp).toLocaleString(intlLocale, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return String(timestamp);
  }
}

export const CheckpointTimelineDropdown: React.FC<CheckpointTimelineDropdownProps> = memo(
  ({ checkpoints, isReverting, disabled = false, onRollback }) => {
    const [isOpen, setIsOpen] = useState(false);
    const [confirmingId, setConfirmingId] = useState<string | null>(null);
    const dropdownRef = useRef<HTMLDivElement>(null);
    const { t, locale } = useI18n();

    const sortedCheckpoints = useMemo(
      () => [...checkpoints].sort((a, b) => b.createdAt - a.createdAt),
      [checkpoints],
    );

    useEffect(() => {
      if (!isOpen) return;

      const handleClickOutside = (e: MouseEvent) => {
        if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
          setIsOpen(false);
          setConfirmingId(null);
        }
      };

      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          setIsOpen(false);
          setConfirmingId(null);
        }
      };

      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKeyDown);
      return () => {
        document.removeEventListener('mousedown', handleClickOutside);
        document.removeEventListener('keydown', handleKeyDown);
      };
    }, [isOpen]);

    if (checkpoints.length === 0) {
      return null;
    }

    const handleToggle = () => {
      setIsOpen((prev) => {
        if (prev) {
          setConfirmingId(null);
        }
        return !prev;
      });
    };

    const handleConfirmRollback = (checkpointId: string) => {
      onRollback(checkpointId);
      setConfirmingId(null);
      setIsOpen(false);
    };

    return (
      <div className="relative inline-block" ref={dropdownRef}>
        <button
          type="button"
          data-testid="checkpoint-timeline-trigger"
          disabled={disabled || isReverting}
          onClick={handleToggle}
          aria-expanded={isOpen}
          aria-haspopup="menu"
          className="flex items-center space-x-1.5 px-2.5 py-1 rounded-lg border border-amber-300/80 bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-300 text-[11px] font-medium transition-all cursor-pointer shadow-soft disabled:opacity-50 disabled:cursor-not-allowed"
          title={t('chat.checkpoints.triggerTitle')}
        >
          <RotateCcw className={`h-3 w-3 ${isReverting ? 'animate-spin' : ''}`} />
          <span>
            {isReverting
              ? t('chat.checkpoints.reverting')
              : t('chat.checkpoints.triggerLabel', { count: checkpoints.length })}
          </span>
          <ChevronDown
            className={`h-3 w-3 transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`}
          />
        </button>

        {isOpen && (
          <div
            role="menu"
            data-testid="checkpoint-timeline-menu"
            className="absolute top-full right-0 mt-1.5 w-80 sm:w-96 rounded-2xl border border-ag-border bg-ag-panel shadow-card p-2 z-50 animate-in fade-in zoom-in-95 duration-150 backdrop-blur-md"
          >
            <div className="flex items-center justify-between px-2 py-1.5 border-b border-ag-border/60 text-xs">
              <div className="flex items-center space-x-1.5 font-semibold text-ag-textPrimary">
                <History className="h-3.5 w-3.5 text-amber-500" />
                <span>{t('chat.checkpoints.menuTitle')}</span>
              </div>
              <span className="font-mono text-[10px] text-amber-700 dark:text-amber-300 bg-amber-500/15 px-1.5 py-0.5 rounded-md">
                {t('chat.checkpoints.count', { count: sortedCheckpoints.length })}
              </span>
            </div>

            <div className="mt-1.5 max-h-72 overflow-y-auto custom-scrollbar space-y-1.5 p-1">
              {sortedCheckpoints.map((ckpt) => {
                const isConfirming = confirmingId === ckpt.id;
                const shortHash = ckpt.commitHash ? ckpt.commitHash.slice(0, 7) : '';
                const filesCount = ckpt.filesCount ?? 0;

                return (
                  <div
                    key={ckpt.id}
                    className="flex items-start justify-between gap-2 rounded-xl border border-ag-border/70 bg-ag-sidebar/40 px-3 py-2 text-xs hover:border-amber-400/50 transition-colors"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div
                        className="font-medium text-ag-textPrimary truncate"
                        title={ckpt.description || t('chat.checkpoints.defaultDescription')}
                      >
                        {ckpt.description?.trim() || t('chat.checkpoints.defaultDescription')}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-ag-textMuted font-mono">
                        <span>{formatCheckpointTime(ckpt.createdAt, locale)}</span>
                        {shortHash && (
                          <span className="px-1 py-0.2 rounded bg-ag-panel border border-ag-border text-ag-textSecondary">
                            {shortHash}
                          </span>
                        )}
                        {filesCount > 0 && (
                          <span>{t('chat.checkpoints.filesCount', { count: filesCount })}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center space-x-1 shrink-0 pt-0.5">
                      {isConfirming ? (
                        <>
                          <button
                            type="button"
                            onClick={() => handleConfirmRollback(ckpt.id)}
                            disabled={isReverting || disabled}
                            className="px-2 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[10.5px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {t('chat.checkpoints.confirmRestore')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmingId(null)}
                            className="px-2 py-1 rounded-lg border border-ag-border bg-ag-panel text-ag-textSecondary hover:text-ag-textPrimary text-[10.5px] transition-colors cursor-pointer"
                          >
                            {t('chat.checkpoints.cancel')}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmingId(ckpt.id)}
                          disabled={isReverting || disabled}
                          className="px-2.5 py-1 rounded-lg border border-amber-300/80 bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-300 text-[10.5px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {t('chat.checkpoints.restore')}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  },
);

CheckpointTimelineDropdown.displayName = 'CheckpointTimelineDropdown';
