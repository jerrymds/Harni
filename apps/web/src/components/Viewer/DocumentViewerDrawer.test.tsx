import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DocumentViewerDrawer } from './DocumentViewerDrawer.js';
import { useAgentStore } from '../../store/useAgentStore.js';

interface MockEditorProps {
  language?: string;
  value?: string;
  onChange?: (value: string | undefined) => void;
}

interface MockDiffEditorProps {
  language?: string;
  original?: string;
  modified?: string;
}

vi.mock('@monaco-editor/react', () => ({
  default: ({ language, value, onChange }: MockEditorProps) => (
    <div data-testid="monaco-editor" data-language={language}>
      <textarea
        data-testid="monaco-textarea"
        value={value}
        onChange={(e) => onChange?.(e.target.value)}
      />
    </div>
  ),
  DiffEditor: ({ language, original, modified }: MockDiffEditorProps) => (
    <div data-testid="monaco-diff-editor" data-language={language}>
      <div data-testid="diff-original">{original}</div>
      <div data-testid="diff-modified">{modified}</div>
    </div>
  ),
}));

describe('DocumentViewerDrawer Component', () => {
  beforeEach(() => {
    useAgentStore.setState({
      isDocumentViewerOpen: false,
      documentViewerWidth: 50,
      activeFile: null,
      activeDiff: null,
      theme: 'dark',
      mcpApps: [],
      activeAuxMcpApp: null,
      drawerActiveTab: 'editor',
    });
  });

  it('renders floating edge button when drawer is closed', () => {
    render(<DocumentViewerDrawer />);

    const toggleBtn = screen.getByTestId('document-viewer-toggle-btn');
    expect(toggleBtn).toBeInTheDocument();
    expect(toggleBtn).toHaveAttribute('aria-label', '開啟文件檢視器');

    const drawer = screen.getByTestId('document-viewer-drawer');
    expect(drawer.className).toContain('translate-x-full');
    expect(drawer.className).toContain('pointer-events-none');
  });

  it('opens drawer when floating edge button is clicked', () => {
    render(<DocumentViewerDrawer />);

    const toggleBtn = screen.getByTestId('document-viewer-toggle-btn');
    fireEvent.click(toggleBtn);

    expect(useAgentStore.getState().isDocumentViewerOpen).toBe(true);
  });

  it('renders open drawer and hides edge button when isDocumentViewerOpen is true', () => {
    useAgentStore.setState({ isDocumentViewerOpen: true, documentViewerWidth: 50 });
    render(<DocumentViewerDrawer />);

    expect(screen.queryByTestId('document-viewer-toggle-btn')).not.toBeInTheDocument();

    const drawer = screen.getByTestId('document-viewer-drawer');
    expect(drawer.className).toContain('translate-x-0');
    expect(drawer.className).not.toContain('translate-x-full');
    expect(drawer.className).toContain('md:w-[50%]');
  });

  it('applies 80% width class when documentViewerWidth is 80', () => {
    useAgentStore.setState({ isDocumentViewerOpen: true, documentViewerWidth: 80 });
    render(<DocumentViewerDrawer />);

    const drawer = screen.getByTestId('document-viewer-drawer');
    expect(drawer.className).toContain('md:w-[80%]');
  });

  it('toggles width between 50% and 80% when clicking width button', () => {
    useAgentStore.setState({ isDocumentViewerOpen: true, documentViewerWidth: 50 });
    render(<DocumentViewerDrawer />);

    const widthBtn = screen.getByRole('button', { name: /展開寬度/i });
    fireEvent.click(widthBtn);
    expect(useAgentStore.getState().documentViewerWidth).toBe(80);

    const restoreBtn = screen.getByRole('button', { name: /還原寬度/i });
    fireEvent.click(restoreBtn);
    expect(useAgentStore.getState().documentViewerWidth).toBe(50);
  });

  it('closes drawer when clicking close drawer button', () => {
    useAgentStore.setState({ isDocumentViewerOpen: true });
    render(<DocumentViewerDrawer />);

    const closeBtn = screen.getByRole('button', { name: /關閉檢視器/i });
    fireEvent.click(closeBtn);
    expect(useAgentStore.getState().isDocumentViewerOpen).toBe(false);
  });

  it('renders active file with filename, save button, and handles saving', () => {
    const mockSaveActiveFile = vi.fn();
    useAgentStore.setState({
      isDocumentViewerOpen: true,
      activeFile: { path: 'src/components/Test.tsx', content: 'const a = 1;' },
      saveActiveFile: mockSaveActiveFile,
    });

    render(<DocumentViewerDrawer />);

    expect(screen.getByText('Test.tsx')).toBeInTheDocument();
    expect(screen.getByTestId('monaco-editor')).toBeInTheDocument();

    const saveBtn = screen.getByRole('button', { name: /儲存/i });
    expect(saveBtn).toBeInTheDocument();
    fireEvent.click(saveBtn);
    expect(mockSaveActiveFile).toHaveBeenCalledWith('const a = 1;');
  });

  it('closes active file when clicking file close button', () => {
    const mockCloseActiveFile = vi.fn();
    useAgentStore.setState({
      isDocumentViewerOpen: true,
      activeFile: { path: 'src/index.ts', content: 'code' },
      closeActiveFile: mockCloseActiveFile,
    });

    render(<DocumentViewerDrawer />);

    const closeFileBtn = screen.getByRole('button', { name: /關閉檔案/i });
    fireEvent.click(closeFileBtn);
    expect(mockCloseActiveFile).toHaveBeenCalledTimes(1);
  });

  it('renders active diff view and handles closing diff review', () => {
    const mockSetActiveDiff = vi.fn();
    useAgentStore.setState({
      isDocumentViewerOpen: true,
      activeDiff: {
        path: 'src/App.tsx',
        originalContent: 'old code',
        newContent: 'new code',
        isNewFile: true,
      },
      setActiveDiff: mockSetActiveDiff,
    });

    render(<DocumentViewerDrawer />);

    expect(screen.getByText('src/App.tsx')).toBeInTheDocument();
    expect(screen.getByText(/新增檔案/i)).toBeInTheDocument();
    expect(screen.getByTestId('monaco-diff-editor')).toBeInTheDocument();

    const doneBtn = screen.getByRole('button', { name: /關閉審查/i });
    fireEvent.click(doneBtn);
    expect(mockSetActiveDiff).toHaveBeenCalledWith(null);
  });

  it('renders empty canvas state when no file or diff is open', () => {
    useAgentStore.setState({
      isDocumentViewerOpen: true,
      activeFile: null,
      activeDiff: null,
    });

    render(<DocumentViewerDrawer />);

    expect(screen.getByText('Coding Agent 工作畫布')).toBeInTheDocument();
    expect(screen.getByText(/從左側「專案檔案」目錄選擇檔案進行檢視/i)).toBeInTheDocument();
  });

  it('renders markdown files in preview mode by default and supports toggling between preview and code mode', () => {
    useAgentStore.setState({
      isDocumentViewerOpen: true,
      activeFile: {
        path: 'docs/SPEC.md',
        content: '# System Specification\n\nThis is the markdown **preview** body.',
      },
    });

    render(<DocumentViewerDrawer />);

    // Shows filename in tab
    expect(screen.getByText('SPEC.md')).toBeInTheDocument();

    // Defaults to preview mode
    expect(screen.getByTestId('markdown-preview-container')).toBeInTheDocument();
    expect(screen.getByText('System Specification')).toBeInTheDocument();
    expect(screen.getByText('preview')).toBeInTheDocument();
    expect(screen.queryByTestId('monaco-editor')).not.toBeInTheDocument();

    // Both Preview and Code buttons are visible
    const previewBtn = screen.getByRole('button', { name: /^檢視$/ });
    const codeBtn = screen.getByRole('button', { name: /^原始碼$/ });
    expect(previewBtn).toBeInTheDocument();
    expect(codeBtn).toBeInTheDocument();

    // Switch to code mode
    fireEvent.click(codeBtn);
    expect(screen.getByTestId('monaco-editor')).toBeInTheDocument();
    expect(screen.queryByTestId('markdown-preview-container')).not.toBeInTheDocument();

    // Switch back to preview mode
    fireEvent.click(previewBtn);
    expect(screen.getByTestId('markdown-preview-container')).toBeInTheDocument();
    expect(screen.queryByTestId('monaco-editor')).not.toBeInTheDocument();
  });

  it('renders non-markdown files in code mode without markdown toggle buttons', () => {
    useAgentStore.setState({
      isDocumentViewerOpen: true,
      activeFile: {
        path: 'src/main.ts',
        content: 'console.log("hello");',
      },
    });

    render(<DocumentViewerDrawer />);

    expect(screen.getByText('main.ts')).toBeInTheDocument();
    expect(screen.getByTestId('monaco-editor')).toBeInTheDocument();
    expect(screen.queryByTestId('markdown-preview-container')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^檢視$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^原始碼$/ })).not.toBeInTheDocument();
  });

  it('sanitizes dangerous URI schemes in markdown preview links', () => {
    useAgentStore.setState({
      isDocumentViewerOpen: true,
      activeFile: {
        path: 'docs/XSS.md',
        content: [
          '[js](javascript:alert(1))',
          '[tabjs](java&#9;script:alert(2))',
          '[vbs](vbscript:msgbox(3))',
          '[data](data:text/html,<script>alert(4)</script>)',
          '[safe](https://example.com/docs)',
          '[rel](./README.md)',
        ].join('\n\n'),
      },
    });

    render(<DocumentViewerDrawer />);

    expect(screen.getByText('js').closest('a')).toHaveAttribute('href', '');
    expect(screen.getByText('tabjs').closest('a')).toHaveAttribute('href', '');
    expect(screen.getByText('vbs').closest('a')).toHaveAttribute('href', '');
    expect(screen.getByText('data').closest('a')).toHaveAttribute('href', '');
    expect(screen.getByRole('link', { name: 'safe' })).toHaveAttribute(
      'href',
      'https://example.com/docs',
    );
    expect(screen.getByRole('link', { name: 'rel' })).toHaveAttribute('href', './README.md');
  });

  it('passes csharp language to monaco-editor for active C# files', () => {
    useAgentStore.setState({
      isDocumentViewerOpen: true,
      activeFile: {
        path: 'src/Services/OrderService.cs',
        content: 'namespace App.Services;\npublic class OrderService {}',
      },
    });

    render(<DocumentViewerDrawer />);

    expect(screen.getByTestId('monaco-editor')).toHaveAttribute('data-language', 'csharp');
  });

  it('passes csharp language to monaco-diff-editor for active C# diffs', () => {
    useAgentStore.setState({
      isDocumentViewerOpen: true,
      activeDiff: {
        path: 'src/Program.cs',
        originalContent: 'Console.WriteLine("old");',
        newContent: 'Console.WriteLine("new");',
        isNewFile: false,
      },
    });

    render(<DocumentViewerDrawer />);

    expect(screen.getByTestId('monaco-diff-editor')).toHaveAttribute('data-language', 'csharp');
  });

  it.each([
    ['scripts/deploy.ps1', 'powershell'],
    ['Dockerfile', 'dockerfile'],
    ['cmd/server/main.go', 'go'],
    ['MyApp.csproj', 'xml'],
  ])('passes %s language (%s) to monaco-editor', (filePath, expectedLanguage) => {
    useAgentStore.setState({
      isDocumentViewerOpen: true,
      activeFile: {
        path: filePath,
        content: '',
      },
    });

    render(<DocumentViewerDrawer />);

    expect(screen.getByTestId('monaco-editor')).toHaveAttribute('data-language', expectedLanguage);
  });

  it('shows aux-pane MCP App edge toggle button and supports multi-tab switching with Editor', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          serverName: 'agent-board',
          uri: 'ui://board/index.html',
          mimeType: 'text/html;profile=mcp-app',
          html: '<html><head></head><body>Board</body></html>',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    useAgentStore.setState({
      isDocumentViewerOpen: false,
      mcpApps: [
        {
          id: 'agent-board:open_task_board',
          serverName: 'agent-board',
          toolName: 'open_task_board',
          qualifiedToolName: 'mcp__agent-board__open_task_board',
          title: 'Task Board',
          resourceUri: 'ui://board/index.html',
          entrypoints: [{ type: 'aux_pane', title: 'Task Board' }],
          hasGlobalEntrypoint: false,
          hasAuxPaneEntrypoint: true,
          auxPaneTitle: 'Task Board',
        },
      ],
    });

    render(<DocumentViewerDrawer />);
    const auxBtn = screen.getByTestId('mcp-app-aux-toggle-btn-agent-board:open_task_board');
    fireEvent.click(auxBtn);

    expect(useAgentStore.getState().isDocumentViewerOpen).toBe(true);
    expect(useAgentStore.getState().drawerActiveTab).toBe('mcp-app');
    expect(await screen.findByTestId('mcp-app-iframe')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('drawer-tab-editor'));
    expect(useAgentStore.getState().drawerActiveTab).toBe('editor');

    fireEvent.click(screen.getByTestId('drawer-tab-mcp-app-agent-board:open_task_board'));
    expect(useAgentStore.getState().drawerActiveTab).toBe('mcp-app');
  });
});
