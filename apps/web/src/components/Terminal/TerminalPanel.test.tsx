import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import { useAgentStore } from '../../store/useAgentStore.js';

const { mockFit, mockDispose, mockOpen, mockLoadAddon } = vi.hoisted(() => ({
  mockFit: vi.fn(),
  mockDispose: vi.fn(),
  mockOpen: vi.fn(),
  mockLoadAddon: vi.fn(),
}));

vi.mock('@xterm/xterm', () => ({
  Terminal: class MockTerminal {
    loadAddon = mockLoadAddon;
    open = mockOpen;
    onData = vi.fn();
    onResize = vi.fn();
    write = vi.fn();
    clear = vi.fn();
    dispose = mockDispose;
  },
}));

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class MockFitAddon {
    fit = mockFit;
  },
}));

vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class MockWebLinksAddon {},
}));

import { TerminalPanel } from './TerminalPanel.js';

describe('TerminalPanel Component', () => {
  const originalRegister = useAgentStore.getState().registerTerminalDataCallback;
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    mockFit.mockClear();
    mockDispose.mockClear();
  });

  afterEach(() => {
    useAgentStore.setState({ registerTerminalDataCallback: originalRegister });
    globalThis.ResizeObserver = originalResizeObserver;
  });

  it('clears terminal data callback and disconnects ResizeObserver on unmount', () => {
    const registerSpy = vi.fn();
    const observeSpy = vi.fn();
    const disconnectSpy = vi.fn();

    globalThis.ResizeObserver = class MockResizeObserver {
      observe = observeSpy;
      disconnect = disconnectSpy;
      unobserve = vi.fn();
      constructor(cb: ResizeObserverCallback) {
        void cb;
      }
    } as unknown as typeof ResizeObserver;

    useAgentStore.setState({ registerTerminalDataCallback: registerSpy });

    const { unmount } = render(<TerminalPanel />);

    expect(registerSpy).toHaveBeenCalledTimes(1);
    expect(typeof registerSpy.mock.calls[0]?.[0]).toBe('function');
    expect(observeSpy).toHaveBeenCalledTimes(1);

    unmount();

    expect(registerSpy).toHaveBeenLastCalledWith(null);
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(mockDispose).toHaveBeenCalledTimes(1);
  });
});
