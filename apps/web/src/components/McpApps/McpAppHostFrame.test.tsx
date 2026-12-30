import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { McpAppHostFrame } from './McpAppHostFrame.js';
import { useAgentStore } from '../../store/useAgentStore.js';

function dispatchFromSource(source: MessageEventSource | null, data: unknown): void {
  window.dispatchEvent(new MessageEvent('message', { source, data }));
}

describe('McpAppHostFrame', () => {
  const sendPromptMock = vi.fn();
  const openFileMock = vi.fn();
  const openMock = vi.fn();
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    useAgentStore.setState({
      theme: 'dark',
      locale: 'zh-TW',
      sendPrompt: sendPromptMock,
      openFile: openFileMock,
    });
    vi.spyOn(window, 'open').mockImplementation(openMock);
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/resource?uri=')) {
        return new Response(
          JSON.stringify({
            serverName: 'agent-board',
            uri: 'ui://board/index.html',
            mimeType: 'text/html;profile=mcp-app',
            html: '<html><head></head><body>Board</body></html>',
            prefersBorder: true,
            scrollable: true,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/tools/call')) {
        return new Response(
          JSON.stringify({
            result: {
              content: [{ type: 'text', text: 'snapshot' }],
              structuredContent: { board: 'main' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses strict sandbox without allow-same-origin and handles full MCP Apps JSON-RPC lifecycle on aux_pane', async () => {
    render(
      <McpAppHostFrame
        serverName="agent-board"
        toolName="open_task_board"
        resourceUri="ui://board/index.html"
        surface="aux_pane"
        toolInput={{ board: 'main' }}
        initialToolResult={{ structuredContent: { tasks: ['T1'] } }}
      />,
    );

    const iframe = (await screen.findByTestId('mcp-app-iframe')) as HTMLIFrameElement;
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin');

    const posted: Array<Record<string, unknown>> = [];
    const fakeWin = {
      postMessage: vi.fn((msg: Record<string, unknown>) => posted.push(msg)),
    } as unknown as Window;
    Object.defineProperty(iframe, 'contentWindow', { value: fakeWin, configurable: true });

    // Wrong event.source must be ignored
    dispatchFromSource(window, { jsonrpc: '2.0', id: 999, method: 'ping' });
    expect(posted).toHaveLength(0);

    // Handshake: ui/initialize
    dispatchFromSource(fakeWin, {
      jsonrpc: '2.0',
      id: 1,
      method: 'ui/initialize',
      params: { protocolVersion: '2026-01-26' },
    });
    expect(posted[0]).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2026-01-26',
        hostInfo: { name: 'harni' },
        hostCapabilities: { serverTools: {}, openLinks: {}, logging: {}, message: {} },
        hostContext: { theme: 'dark', locale: 'zh-TW' },
      },
    });

    // ui/notifications/initialized -> pushes tool-input and tool-result
    dispatchFromSource(fakeWin, { jsonrpc: '2.0', method: 'ui/notifications/initialized' });
    expect(posted[1]).toEqual({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-input',
      params: { arguments: { board: 'main' } },
    });
    expect(posted[2]).toEqual({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-result',
      params: { structuredContent: { tasks: ['T1'] } },
    });

    // tools/call proxy
    dispatchFromSource(fakeWin, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'app_get_board_snapshot', arguments: { limit: 10 } },
    });
    await waitFor(() => {
      expect(posted.some((m) => m.id === 2)).toBe(true);
    });
    expect(posted.find((m) => m.id === 2)?.result).toEqual({
      content: [{ type: 'text', text: 'snapshot' }],
      structuredContent: { board: 'main' },
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/mcp/apps/agent-board/tools/call'),
      expect.objectContaining({ method: 'POST' }),
    );

    // ui/open-link allows https and rejects javascript:
    dispatchFromSource(fakeWin, {
      jsonrpc: '2.0',
      id: 3,
      method: 'ui/open-link',
      params: { url: 'https://example.com' },
    });
    expect(openMock).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener,noreferrer');
    expect(posted.find((m) => m.id === 3)?.result).toEqual({});

    dispatchFromSource(fakeWin, {
      jsonrpc: '2.0',
      id: 4,
      method: 'ui/open-link',
      params: { url: 'javascript:alert(1)' },
    });
    expect(posted.find((m) => m.id === 4)?.result).toEqual({ isError: true });

    // ui/message forwards text to sendPrompt
    dispatchFromSource(fakeWin, {
      jsonrpc: '2.0',
      id: 5,
      method: 'ui/message',
      params: { content: [{ type: 'text', text: 'Start task T1' }] },
    });
    expect(sendPromptMock).toHaveBeenCalledWith('Start task T1');
    expect(posted.find((m) => m.id === 5)?.result).toEqual({});

    // toggle-aux-pane opens file in Harni editor
    dispatchFromSource(fakeWin, {
      jsonrpc: '2.0',
      id: 6,
      method: 'com.google.antigravity/toggle-aux-pane',
      params: { tabType: 'fileView', uri: 'file:///D:/Work/Project/Harni/README.md' },
    });
    expect(openFileMock).toHaveBeenCalledWith('D:/Work/Project/Harni/README.md');
    expect(posted.find((m) => m.id === 6)?.result).toEqual({});

    // Live theme change emits ui/notifications/host-context-changed
    act(() => {
      useAgentStore.setState({ theme: 'lavender' });
    });
    await waitFor(() => {
      expect(
        posted.some((m) => m.method === 'ui/notifications/host-context-changed'),
      ).toBe(true);
    });
    const ctxChanged = posted.find((m) => m.method === 'ui/notifications/host-context-changed');
    expect((ctxChanged?.params as { theme: string })?.theme).toBe('light');
  });

  it('omits message capability on global surface, rejects ui/message, and ignores size-changed', async () => {
    render(
      <McpAppHostFrame
        serverName="agent-board"
        toolName="open_task_board"
        resourceUri="ui://board/index.html"
        surface="global"
      />,
    );

    const iframe = (await screen.findByTestId('mcp-app-iframe')) as HTMLIFrameElement;
    const posted: Array<Record<string, unknown>> = [];
    const fakeWin = {
      postMessage: vi.fn((msg: Record<string, unknown>) => posted.push(msg)),
    } as unknown as Window;
    Object.defineProperty(iframe, 'contentWindow', { value: fakeWin, configurable: true });

    dispatchFromSource(fakeWin, { jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {} });
    const caps = (posted[0]?.result as { hostCapabilities: Record<string, unknown> })?.hostCapabilities;
    expect(caps.message).toBeUndefined();

    dispatchFromSource(fakeWin, {
      jsonrpc: '2.0',
      id: 2,
      method: 'ui/message',
      params: { content: [{ type: 'text', text: 'nope' }] },
    });
    expect(sendPromptMock).not.toHaveBeenCalled();
    expect(posted.find((m) => m.id === 2)?.result).toEqual({ isError: true });

    dispatchFromSource(fakeWin, {
      jsonrpc: '2.0',
      method: 'ui/notifications/size-changed',
      params: { height: 500 },
    });
    expect(iframe.parentElement?.style.height).toBe('');
  });

  it('resizes inline surface clamped to [150, 800]', async () => {
    render(
      <McpAppHostFrame
        serverName="agent-board"
        toolName="widget"
        resourceUri="ui://board/index.html"
        surface="inline"
      />,
    );

    const iframe = (await screen.findByTestId('mcp-app-iframe')) as HTMLIFrameElement;
    const fakeWin = { postMessage: vi.fn() } as unknown as Window;
    Object.defineProperty(iframe, 'contentWindow', { value: fakeWin, configurable: true });

    dispatchFromSource(fakeWin, {
      jsonrpc: '2.0',
      method: 'ui/notifications/size-changed',
      params: { height: 420 },
    });
    await waitFor(() => {
      expect(iframe.parentElement?.style.height).toBe('420px');
    });

    dispatchFromSource(fakeWin, {
      jsonrpc: '2.0',
      method: 'ui/notifications/size-changed',
      params: { height: 5000 },
    });
    await waitFor(() => {
      expect(iframe.parentElement?.style.height).toBe('800px');
    });
  });
});
