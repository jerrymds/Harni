import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import { useAgentStore } from '../../store/useAgentStore.js';

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn().mockResolvedValue({ svg: '<svg data-testid="editor-mermaid-svg" />' }),
  },
}));

vi.mock('@monaco-editor/react', () => ({
  default: ({ value, onChange }: { value?: string; onChange?: (v?: string) => void }) => (
    <textarea
      data-testid="mock-monaco"
      value={value}
      onChange={(e) => onChange?.(e.target.value)}
    />
  ),
  DiffEditor: () => <div data-testid="mock-diff-editor" />,
}));

import { EditorPanel } from './EditorPanel.js';

describe('EditorPanel Component', () => {
  const originalSave = useAgentStore.getState().saveActiveFile;

  beforeEach(() => {
    useAgentStore.setState({
      activeFile: { path: 'src/app.ts', content: 'initial' },
      activeDiff: null,
      isDocumentViewerOpen: true,
      theme: 'light',
    });
  });

  afterEach(() => {
    useAgentStore.setState({
      saveActiveFile: originalSave,
      activeFile: null,
      activeDiff: null,
      isDocumentViewerOpen: false,
    });
    vi.restoreAllMocks();
  });

  it('saves latest content on Ctrl+S only when isDocumentViewerOpen && activeFile, without rebinding on typing', () => {
    const saveSpy = vi.fn();
    useAgentStore.setState({ saveActiveFile: saveSpy });

    const addSpy = vi.spyOn(window, 'addEventListener');
    const { getByTestId, rerender } = render(<EditorPanel />);

    const keydownRegistrationsBefore = addSpy.mock.calls.filter(([t]) => t === 'keydown').length;

    // Typing updates currentContent without re-binding window keydown listener
    const editor = getByTestId('mock-monaco');
    fireEvent.change(editor, { target: { value: 'updated content' } });

    const keydownRegistrationsAfter = addSpy.mock.calls.filter(([t]) => t === 'keydown').length;
    expect(keydownRegistrationsAfter).toBe(keydownRegistrationsBefore);

    // Pressing Ctrl+S invokes saveActiveFile with latest typed content
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(saveSpy).toHaveBeenCalledWith('updated content');

    // When document viewer is closed, Ctrl+S should not trigger saveActiveFile
    saveSpy.mockClear();
    useAgentStore.setState({ isDocumentViewerOpen: false });
    rerender(<EditorPanel />);
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it('renders MermaidBlock inside markdown preview for mermaid code blocks', async () => {
    useAgentStore.setState({
      activeFile: {
        path: 'docs/architecture.md',
        content: '# Architecture\n\n```mermaid\ngraph LR;\nA-->B;\n```',
      },
      isDocumentViewerOpen: true,
    });

    const { getByTestId } = render(<EditorPanel />);
    expect(getByTestId('markdown-preview-container')).toBeInTheDocument();
    expect(getByTestId('mermaid-block')).toBeInTheDocument();

    await waitFor(() => {
      expect(getByTestId('editor-mermaid-svg')).toBeInTheDocument();
    });
  });
});
