import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import type { ModelInfo } from '@harni/types';
import { useI18n } from '../../../i18n/useI18n.js';

export interface SearchableModelSelectProps {
  value: string;
  models: ModelInfo[];
  onChange: (modelId: string) => void;
  disabled?: boolean;
  placeholder?: string;
  ariaLabel?: string;
}

export const SearchableModelSelect: React.FC<SearchableModelSelectProps> = ({
  value,
  models,
  onChange,
  disabled = false,
  placeholder,
  ariaLabel,
}) => {
  const { t } = useI18n();
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const prevSearchRef = useRef(search);

  const baseModels = useMemo<ModelInfo[]>(() => {
    if (value && !models.some((m) => m.id === value)) {
      return [{ id: value, name: value }, ...models];
    }
    return models;
  }, [models, value]);

  const trimmedSearch = search.trim();
  const normalizedQuery = trimmedSearch.toLowerCase();

  const filteredModels = useMemo(() => {
    if (!normalizedQuery) {
      return baseModels;
    }
    return baseModels.filter((m) => {
      const idMatch = m.id.toLowerCase().includes(normalizedQuery);
      const nameMatch = (m.name || '').toLowerCase().includes(normalizedQuery);
      const descMatch = (m.description || '').toLowerCase().includes(normalizedQuery);
      return idMatch || nameMatch || descMatch;
    });
  }, [baseModels, normalizedQuery]);

  const showCustomOption = useMemo(() => {
    if (!trimmedSearch) return false;
    return !baseModels.some((m) => m.id.toLowerCase() === normalizedQuery);
  }, [baseModels, normalizedQuery, trimmedSearch]);

  const totalOptions = filteredModels.length + (showCustomOption ? 1 : 0);

  const selectedModel = useMemo(
    () => models.find((m) => m.id === value),
    [models, value],
  );

  const displayLabel = selectedModel
    ? selectedModel.name && selectedModel.name !== selectedModel.id
      ? `${selectedModel.name} (${selectedModel.id})`
      : selectedModel.id
    : value || placeholder || t('models.select.defaultPlaceholder');

  const closeDropdown = () => {
    setIsOpen(false);
    setSearch('');
  };

  const handleSelect = (selectedId: string) => {
    onChange(selectedId);
    closeDropdown();
  };

  useEffect(() => {
    if (!isOpen) return;
    searchInputRef.current?.focus();
    const selectedIdx = filteredModels.findIndex((m) => m.id === value);
    setHighlightedIndex(selectedIdx >= 0 ? selectedIdx : totalOptions > 0 ? 0 : -1);
    // Only run initialization when opening
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      prevSearchRef.current = search;
      return;
    }
    if (prevSearchRef.current !== search) {
      prevSearchRef.current = search;
      setHighlightedIndex(totalOptions > 0 ? 0 : -1);
    } else {
      setHighlightedIndex((prev) => {
        if (totalOptions === 0) return -1;
        if (prev < 0) return 0;
        if (prev >= totalOptions) return totalOptions - 1;
        return prev;
      });
    }
  }, [search, totalOptions, isOpen]);

  useEffect(() => {
    if (!isOpen || highlightedIndex < 0) return;
    optionRefs.current[highlightedIndex]?.scrollIntoView?.({ block: 'nearest' });
  }, [highlightedIndex, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleMouseDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        closeDropdown();
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    return () => document.removeEventListener('mousedown', handleMouseDown);
  }, [isOpen]);

  useEffect(() => {
    if (disabled && isOpen) {
      closeDropdown();
    }
  }, [disabled, isOpen]);

  const handleDropdownKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeDropdown();
      triggerRef.current?.focus();
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (totalOptions > 0) {
        setHighlightedIndex((prev) => (prev + 1) % totalOptions);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (totalOptions > 0) {
        setHighlightedIndex((prev) => (prev <= 0 ? totalOptions - 1 : prev - 1));
      }
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightedIndex >= 0 && highlightedIndex < filteredModels.length) {
        handleSelect(filteredModels[highlightedIndex]!.id);
      } else if (showCustomOption && highlightedIndex === filteredModels.length) {
        handleSelect(trimmedSearch);
      } else if (filteredModels.length === 1 && !showCustomOption) {
        handleSelect(filteredModels[0]!.id);
      } else if (showCustomOption && filteredModels.length === 0) {
        handleSelect(trimmedSearch);
      }
    }
  };

  return (
    <div ref={containerRef} className="relative flex-1 min-w-0">
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel || t('models.select.defaultAriaLabel')}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          if (isOpen) {
            closeDropdown();
          } else {
            setIsOpen(true);
          }
        }}
        onKeyDown={(e) => {
          if (!isOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            if (!disabled) {
              setIsOpen(true);
            }
          } else if (isOpen && e.key === 'Escape') {
            e.preventDefault();
            closeDropdown();
          }
        }}
        className="w-full flex items-center justify-between gap-2 rounded-xl border border-ag-border bg-ag-panel px-2.5 py-1.5 text-left text-xs text-ag-textPrimary outline-none focus:border-ag-primary disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
      >
        <span className={`truncate ${value ? 'text-ag-textPrimary' : 'text-ag-textMuted'}`}>
          {displayLabel}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-ag-textMuted transition-transform ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {isOpen && (
        <div
          onKeyDown={handleDropdownKeyDown}
          className="absolute left-0 right-0 top-full z-30 mt-1 rounded-xl border border-ag-border bg-ag-panel shadow-lg overflow-hidden"
        >
          <div className="flex items-center gap-1.5 border-b border-ag-border bg-ag-sidebar/40 px-2.5 py-1.5">
            <Search className="h-3.5 w-3.5 shrink-0 text-ag-textMuted" />
            <input
              ref={searchInputRef}
              type="text"
              aria-label={t('models.select.searchAriaLabel')}
              placeholder={t('models.select.searchPlaceholder')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full bg-transparent text-xs text-ag-textPrimary placeholder:text-ag-textMuted outline-none"
            />
            {search && (
              <button
                type="button"
                aria-label={t('models.select.clearSearchAriaLabel')}
                onClick={() => {
                  setSearch('');
                  searchInputRef.current?.focus();
                }}
                className="rounded p-0.5 text-ag-textMuted hover:text-ag-textPrimary cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div role="listbox" className="max-h-56 overflow-y-auto py-1">
            {filteredModels.map((item, idx) => {
              const isSelected = item.id === value;
              const isHighlighted = idx === highlightedIndex;
              const hasSeparateName = Boolean(item.name && item.name !== item.id);

              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    optionRefs.current[idx] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setHighlightedIndex(idx)}
                  onClick={() => handleSelect(item.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                    isHighlighted
                      ? 'bg-ag-primaryLight text-ag-primary'
                      : isSelected
                        ? 'bg-ag-sidebar/60 text-ag-textPrimary'
                        : 'text-ag-textPrimary hover:bg-ag-sidebar'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{item.name || item.id}</div>
                    {hasSeparateName && (
                      <div className="truncate font-mono text-[10.5px] text-ag-textMuted">
                        {item.id}
                      </div>
                    )}
                  </div>
                  {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-ag-primary" />}
                </button>
              );
            })}

            {showCustomOption && (
              <button
                ref={(el) => {
                  optionRefs.current[filteredModels.length] = el;
                }}
                type="button"
                role="option"
                aria-selected={false}
                onMouseEnter={() => setHighlightedIndex(filteredModels.length)}
                onClick={() => handleSelect(trimmedSearch)}
                className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                  highlightedIndex === filteredModels.length
                    ? 'bg-ag-primaryLight text-ag-primary'
                    : 'text-ag-textSecondary hover:bg-ag-sidebar'
                }`}
              >
                <span className="truncate">{t('models.select.useCustomModelId', { id: trimmedSearch })}</span>
              </button>
            )}

            {filteredModels.length === 0 && !trimmedSearch && (
              <div className="px-3 py-2 text-xs text-ag-textMuted">
                {t('models.select.emptyList')}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
