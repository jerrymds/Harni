import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ModelInfo } from '@harni/types';
import { SearchableModelSelect } from './SearchableModelSelect.js';

describe('SearchableModelSelect Component', () => {
  const models: ModelInfo[] = [
    { id: 'model-alpha', name: 'Alpha Model' },
    { id: 'model-beta', name: 'Beta Model' },
    { id: 'model-gamma', name: 'Gamma Model' },
  ];

  it('highlights the currently selected model when opening the dropdown', () => {
    const onChange = vi.fn();
    render(
      <SearchableModelSelect
        value="model-gamma"
        models={models}
        onChange={onChange}
        ariaLabel="選擇模型"
      />,
    );

    const trigger = screen.getByRole('button', { name: '選擇模型' });
    fireEvent.click(trigger);

    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(3);
    // model-gamma (index 2) must be highlighted and NOT overwritten to index 0
    expect(options[2]).toHaveClass('bg-ag-primaryLight');
    expect(options[0]).not.toHaveClass('bg-ag-primaryLight');

    // Pressing Enter immediately selects the highlighted (currently selected) model
    const searchInput = screen.getByLabelText('搜尋模型');
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('model-gamma');
  });

  it('resets highlightedIndex to 0 only when search query changes', () => {
    const onChange = vi.fn();
    render(
      <SearchableModelSelect
        value="model-gamma"
        models={models}
        onChange={onChange}
        ariaLabel="選擇模型"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '選擇模型' }));
    const searchInput = screen.getByLabelText('搜尋模型');

    fireEvent.change(searchInput, { target: { value: 'Beta' } });

    const options = screen.getAllByRole('option');
    expect(options[0]).toHaveTextContent('Beta Model');
    expect(options[0]).toHaveClass('bg-ag-primaryLight');
  });
});
