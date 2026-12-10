import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import {
  applyDocumentLocale,
  detectBrowserLocale,
  dictionaries,
  getCurrentLocale,
  getInitialLocale,
  LOCALE_STORAGE_KEY,
  setCurrentLocale,
  SUPPORTED_LOCALES,
  t,
} from './index.js';
import { Header } from '../components/Layout/Header.js';
import { SettingsModal } from '../components/Settings/SettingsModal.js';
import { useAgentStore } from '../store/useAgentStore.js';
import { getAuthHeaders } from '../store/utils.js';

function collectLeafEntries(
  obj: Record<string, unknown>,
  prefix = '',
): Array<{ key: string; value: unknown }> {
  const entries: Array<{ key: string; value: unknown }> = [];
  for (const [k, v] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      entries.push(...collectLeafEntries(v as Record<string, unknown>, fullKey));
    } else {
      entries.push({ key: fullKey, value: v });
    }
  }
  return entries;
}

function extractPlaceholders(str: string): string[] {
  const matches = str.match(/\{([a-zA-Z0-9_]+)\}/g) ?? [];
  return [...new Set(matches)].sort();
}

describe('Web i18n Core & Store Integration', () => {
  const originalLanguageDesc = Object.getOwnPropertyDescriptor(navigator, 'language');
  const originalLanguagesDesc = Object.getOwnPropertyDescriptor(navigator, 'languages');

  const mockNavigatorLocales = (language: string, languages: string[]) => {
    Object.defineProperty(navigator, 'language', {
      configurable: true,
      writable: true,
      value: language,
    });
    Object.defineProperty(navigator, 'languages', {
      configurable: true,
      writable: true,
      value: languages,
    });
  };

  beforeEach(() => {
    localStorage.clear();
    setCurrentLocale('zh-TW');
    useAgentStore.setState({
      locale: 'zh-TW',
      ws: null,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalLanguageDesc) {
      Object.defineProperty(navigator, 'language', originalLanguageDesc);
    }
    if (originalLanguagesDesc) {
      Object.defineProperty(navigator, 'languages', originalLanguagesDesc);
    }
  });

  it('maintains 100% key parity, non-empty values, and matching placeholders across en, zh-TW, and zh-CN', () => {
    const enEntries = collectLeafEntries(dictionaries.en as unknown as Record<string, unknown>);
    const enMap = new Map(enEntries.map((e) => [e.key, e.value]));
    expect(enEntries.length).toBeGreaterThan(20);

    for (const locale of SUPPORTED_LOCALES) {
      const entries = collectLeafEntries(dictionaries[locale] as unknown as Record<string, unknown>);
      const map = new Map(entries.map((e) => [e.key, e.value]));

      expect([...map.keys()].sort()).toEqual([...enMap.keys()].sort());

      for (const [key, value] of map.entries()) {
        expect(typeof value, `${locale}:${key} should be string`).toBe('string');
        expect((value as string).trim().length, `${locale}:${key} should be non-empty`).toBeGreaterThan(0);

        const enVal = enMap.get(key) as string;
        expect(extractPlaceholders(value as string), `${locale}:${key} placeholders mismatch`).toEqual(
          extractPlaceholders(enVal),
        );
      }
    }
  });

  it.each([
    ['en-US', ['en-US', 'en'], 'en'],
    ['zh-TW', ['zh-TW', 'zh'], 'zh-TW'],
    ['zh-HK', ['zh-HK'], 'zh-TW'],
    ['zh-Hant', ['zh-Hant'], 'zh-TW'],
    ['zh-CN', ['zh-CN', 'zh'], 'zh-CN'],
    ['zh-SG', ['zh-SG'], 'zh-CN'],
    ['zh', ['zh'], 'zh-CN'],
    ['ja-JP', ['ja-JP', 'ja'], 'en'],
    ['fr-FR', ['fr-FR', 'fr'], 'en'],
  ] as const)('detectBrowserLocale(%s) resolves to %s', (lang, langs, expected) => {
    mockNavigatorLocales(lang, [...langs]);
    expect(detectBrowserLocale()).toBe(expected);
  });

  it('getInitialLocale prioritizes valid localStorage over navigator and falls back on invalid value', () => {
    mockNavigatorLocales('zh-TW', ['zh-TW']);
    expect(getInitialLocale()).toBe('zh-TW');

    localStorage.setItem(LOCALE_STORAGE_KEY, 'zh-CN');
    expect(getInitialLocale()).toBe('zh-CN');

    localStorage.setItem(LOCALE_STORAGE_KEY, 'invalid-locale');
    mockNavigatorLocales('en-US', ['en-US']);
    expect(getInitialLocale()).toBe('en');
  });

  it('interpolates parameters and respects localeOverride in t()', () => {
    setCurrentLocale('en');
    expect(
      t('notifications.chat.compactedNotice', {
        beforeCount: 12,
        afterCount: 4,
        beforeTokens: 3000,
        afterTokens: 800,
      }),
    ).toBe('🗜️ Context compacted: messages 12 → 4, estimated tokens 3000 → 800');

    expect(
      t(
        'notifications.chat.compactedNotice',
        { beforeCount: 12, afterCount: 4, beforeTokens: 3000, afterTokens: 800 },
        'zh-CN',
      ),
    ).toBe('🗜️ 上下文已压缩：消息 12 → 4 条，估算 Token 3000 → 800');
  });

  it('applyDocumentLocale updates document.documentElement.lang and document.title', () => {
    applyDocumentLocale('en');
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe('Harni - Personal Coding Agent');

    applyDocumentLocale('zh-CN');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(document.title).toBe('Harni - 个人编程助手');
  });

  it('setLocale persists to localStorage, updates document, syncs to /api/db/settings, and sends WS locale:set', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ success: true }), { status: 200 }),
    );
    const sentFrames: Array<{ type: string; payload: unknown }> = [];
    const mockWs = {
      readyState: 1,
      send: vi.fn((raw: string) => {
        sentFrames.push(JSON.parse(raw));
      }),
    };
    useAgentStore.setState({ ws: mockWs as unknown as WebSocket });

    useAgentStore.getState().setLocale('en');

    expect(useAgentStore.getState().locale).toBe('en');
    expect(getCurrentLocale()).toBe('en');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe('Harni - Personal Coding Agent');

    const settingsCall = fetchSpy.mock.calls.find((c) => String(c[0]).includes('/api/db/settings'));
    expect(settingsCall).toBeDefined();
    expect(JSON.parse(String(settingsCall?.[1]?.body))).toEqual({ locale: 'en' });

    expect(sentFrames).toContainEqual({
      type: 'locale:set',
      payload: { locale: 'en' },
    });

    const headers = getAuthHeaders();
    expect(headers['X-Harni-Locale']).toBe('en');
    expect(headers['Accept-Language']).toBe('en');
  });

  it('propagates locale in user:prompt, ws.onopen locale:set, initFromDB, and OAuth popup URL', async () => {
    const sentPayloads: Array<{ type: string; payload: Record<string, unknown> }> = [];
    let onopenHandler: (() => void) | null = null;
    const fakeWs = {
      readyState: 1,
      send: vi.fn((raw: string) => sentPayloads.push(JSON.parse(raw))),
      set onopen(fn: (() => void) | null) {
        onopenHandler = fn;
      },
      get onopen() {
        return onopenHandler;
      },
      onmessage: null,
      onclose: null,
      onerror: null,
    };

    const originalWS = globalThis.WebSocket;
    globalThis.WebSocket = Object.assign(
      function () {
        return fakeWs as unknown as WebSocket;
      },
      { OPEN: 1 },
    ) as unknown as typeof WebSocket;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/db/init')) {
        return new Response(
          JSON.stringify({
            folders: [],
            sessions: [],
            settings: { locale: 'zh-CN' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    try {
      useAgentStore.setState({
        ws: null,
        locale: 'en',
        currentSessionId: 'sess_i18n_1',
        sessions: [
          {
            id: 'sess_i18n_1',
            folderId: 'folder_default',
            title: 'I18n Test',
            status: 'idle',
            messages: [],
            messageCount: 0,
            mode: 'code',
            provider: 'antigravity',
            model: 'gemini-3.8-flash',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      });

      useAgentStore.getState().connect();
      fakeWs.onopen?.();
      expect(sentPayloads).toContainEqual({
        type: 'locale:set',
        payload: { locale: 'en' },
      });

      useAgentStore.getState().sendPrompt('Hello i18n');
      const promptFrame = sentPayloads.find((m) => m.type === 'user:prompt');
      expect(promptFrame?.payload.locale).toBe('en');

      await useAgentStore.getState().initFromDB();
      expect(useAgentStore.getState().locale).toBe('zh-CN');
      expect(getCurrentLocale()).toBe('zh-CN');
      expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('zh-CN');
      expect(document.documentElement.lang).toBe('zh-CN');

      const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
      await useAgentStore.getState().loginWithGoogle();
      expect(openSpy).toHaveBeenCalledWith(
        expect.stringContaining('/auth/google/login?lang=zh-CN'),
        'GoogleAuthPopup',
        expect.any(String),
      );
      expect(fetchSpy).toHaveBeenCalled();
    } finally {
      globalThis.WebSocket = originalWS;
    }
  });

  it('Header language quick-switcher updates Header UI live, document.lang, localStorage, and /api/db/settings', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ success: true }), { status: 200 }),
    );

    render(React.createElement(Header));
    expect(screen.getByText('設定')).toBeInTheDocument();

    // Open language menu and switch to English
    fireEvent.click(screen.getByTestId('header-locale-switcher'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'English' }));

    expect(screen.getByText('Settings')).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('en');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');

    const enSettingsCall = fetchSpy.mock.calls.find(
      (c) =>
        String(c[0]).includes('/api/db/settings') &&
        JSON.parse(String(c[1]?.body)).locale === 'en',
    );
    expect(enSettingsCall).toBeDefined();

    // Re-open language menu and switch to Simplified Chinese
    fireEvent.click(screen.getByTestId('header-locale-switcher'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: '中文(简体)' }));

    expect(screen.getByText('设置')).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('zh-CN');

    const zhCnSettingsCall = fetchSpy.mock.calls.find(
      (c) =>
        String(c[0]).includes('/api/db/settings') &&
        JSON.parse(String(c[1]?.body)).locale === 'zh-CN',
    );
    expect(zhCnSettingsCall).toBeDefined();
  });

  it('SettingsModal Appearance language selector supports live preview, cancel revert, and save persist', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ success: true }), { status: 200 }),
    );
    const prevState = useAgentStore.getState();
    const originalActions = {
      fetchWorkflowPlugins: prevState.fetchWorkflowPlugins,
      fetchCredentials: prevState.fetchCredentials,
      fetchAnthropicAuthStatus: prevState.fetchAnthropicAuthStatus,
      fetchOpenAIAuthStatus: prevState.fetchOpenAIAuthStatus,
      fetchModels: prevState.fetchModels,
      fetchSkills: prevState.fetchSkills,
    };

    try {
      useAgentStore.setState({
        fetchWorkflowPlugins: vi.fn().mockResolvedValue(undefined),
        fetchCredentials: vi.fn().mockResolvedValue(undefined),
        fetchAnthropicAuthStatus: vi.fn().mockResolvedValue(undefined),
        fetchOpenAIAuthStatus: vi.fn().mockResolvedValue(undefined),
        fetchModels: vi.fn().mockResolvedValue(undefined),
        fetchSkills: vi.fn().mockResolvedValue(undefined),
        locale: 'zh-TW',
        isSettingsOpen: true,
        settingsInitialTab: 'appearance',
      });
      setCurrentLocale('zh-TW');
      applyDocumentLocale('zh-TW');

      render(React.createElement(SettingsModal));

      // Live preview in English
      fireEvent.click(screen.getByTestId('settings-locale-en'));
      expect(screen.getByText('Settings & Preferences')).toBeInTheDocument();
      expect(screen.getByText('Interface Language')).toBeInTheDocument();
      expect(useAgentStore.getState().locale).toBe('en');

      // Cancel reverts locale back to initial 'zh-TW'
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(useAgentStore.getState().isSettingsOpen).toBe(false);
      expect(useAgentStore.getState().locale).toBe('zh-TW');
      expect(getCurrentLocale()).toBe('zh-TW');
      expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('zh-TW');
      expect(document.documentElement.lang).toBe('zh-TW');

      // Re-open, select zh-CN, and Save
      act(() => {
        useAgentStore.setState({
          isSettingsOpen: true,
          settingsInitialTab: 'appearance',
        });
      });

      fireEvent.click(screen.getByTestId('settings-locale-zh-CN'));
      expect(screen.getByText('系统与偏好设置 (Settings & Preferences)')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
      expect(useAgentStore.getState().locale).toBe('zh-CN');
      expect(getCurrentLocale()).toBe('zh-CN');
      expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('zh-CN');
      expect(document.documentElement.lang).toBe('zh-CN');

      const zhCnSettingsCall = fetchSpy.mock.calls.find(
        (c) =>
          String(c[0]).includes('/api/db/settings') &&
          JSON.parse(String(c[1]?.body)).locale === 'zh-CN',
      );
      expect(zhCnSettingsCall).toBeDefined();
    } finally {
      useAgentStore.setState({
        ...originalActions,
        isSettingsOpen: false,
        settingsInitialTab: null,
      });
    }
  });

  it('initFromDB() hydrates store locale, localStorage, and document.documentElement.lang from DB settings', async () => {
    setCurrentLocale('en');
    applyDocumentLocale('en');
    useAgentStore.setState({ locale: 'en' });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/db/init')) {
        return new Response(
          JSON.stringify({
            folders: [],
            sessions: [],
            settings: { locale: 'zh-CN' },
            credentials: {},
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    await useAgentStore.getState().initFromDB();

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/db/init'),
      expect.any(Object),
    );
    expect(useAgentStore.getState().locale).toBe('zh-CN');
    expect(getCurrentLocale()).toBe('zh-CN');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('zh-CN');
    expect(document.documentElement.lang).toBe('zh-CN');
  });
});
