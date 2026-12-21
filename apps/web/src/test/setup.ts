import '@testing-library/jest-dom/vitest';

// Ensure default browser locale in tests stays zh-TW for existing component assertions
if (typeof navigator !== 'undefined') {
  Object.defineProperty(navigator, 'language', {
    configurable: true,
    writable: true,
    value: 'zh-TW',
  });
  Object.defineProperty(navigator, 'languages', {
    configurable: true,
    writable: true,
    value: ['zh-TW', 'zh'],
  });
}

// Polyfills and mocks for DOM environment
if (typeof window !== 'undefined') {
  // Node.js 25+ defines globalThis.localStorage / sessionStorage as getters that return
  // undefined (with ExperimentalWarning) when --localstorage-file is not provided.
  // Ensure both window and globalThis expose working Storage instances in Vitest/jsdom.
  class MemoryStorage implements Storage {
    private data = new Map<string, string>();

    get length(): number {
      return this.data.size;
    }

    clear(): void {
      this.data.clear();
    }

    getItem(key: string): string | null {
      return this.data.get(String(key)) ?? null;
    }

    key(index: number): string | null {
      if (index < 0 || index >= this.data.size) return null;
      return Array.from(this.data.keys())[index] ?? null;
    }

    removeItem(key: string): void {
      this.data.delete(String(key));
    }

    setItem(key: string, value: string): void {
      this.data.set(String(key), String(value));
    }
  }

  const isWorkingStorage = (candidate: unknown): candidate is Storage => {
    if (!candidate || typeof candidate !== 'object') return false;
    const s = candidate as Partial<Storage>;
    return (
      typeof s.getItem === 'function' &&
      typeof s.setItem === 'function' &&
      typeof s.removeItem === 'function' &&
      typeof s.clear === 'function'
    );
  };

  let installedMemoryStorage = false;
  for (const storageKey of ['localStorage', 'sessionStorage'] as const) {
    let winStorage: unknown;
    try {
      winStorage = window[storageKey];
    } catch {
      winStorage = undefined;
    }

    let storage: Storage;
    if (isWorkingStorage(winStorage)) {
      storage = winStorage;
    } else {
      storage = new MemoryStorage();
      installedMemoryStorage = true;
      Object.defineProperty(window, storageKey, {
        configurable: true,
        writable: true,
        value: storage,
      });
    }

    const globalDesc = Object.getOwnPropertyDescriptor(globalThis, storageKey);
    let globalWorking = false;
    if (!globalDesc?.get) {
      try {
        globalWorking = isWorkingStorage((globalThis as Record<string, unknown>)[storageKey]);
      } catch {
        globalWorking = false;
      }
    }

    if (!globalWorking) {
      Object.defineProperty(globalThis, storageKey, {
        configurable: true,
        writable: true,
        value: storage,
      });
    }
  }

  if (installedMemoryStorage || typeof globalThis.Storage !== 'function') {
    Object.defineProperty(window, 'Storage', {
      configurable: true,
      writable: true,
      value: MemoryStorage,
    });
    Object.defineProperty(globalThis, 'Storage', {
      configurable: true,
      writable: true,
      value: MemoryStorage,
    });
  }

  // Mock window.matchMedia
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });

  // Mock ResizeObserver
  class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  window.ResizeObserver = MockResizeObserver as any;

  // Mock WebSocket
  class MockWebSocket {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((event: any) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((err: any) => void) | null = null;
    send() {}
    close() {}
  }
  (window as any).WebSocket = MockWebSocket;
}
