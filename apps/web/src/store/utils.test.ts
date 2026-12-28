import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { ChatSession, FileAttachment } from '@harni/types';
import {
  PROVIDER_DEFAULT_MODELS,
  getInitialSavedProviderAndModel,
  normalizePersistedProvider,
  getApiBase,
  getServerAuthToken,
  getAuthHeaders,
  apiFetch,
  deleteSessionFromDB,
  deleteFolderFromDB,
  clearMessagesInDB,
  syncSessionToDB,
  safeStorageSet,
  stripAttachmentDataUrls,
  saveSessionsToStorage,
  persistGoogleAuthMetadata,
  generateClientId,
  isTrustedOAuthOrigin,
} from './utils.js';

describe('Store Utils & Network Helpers', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('provides default models for all supported providers', () => {
    expect(PROVIDER_DEFAULT_MODELS.antigravity).toBe('gemini-3.8-flash');
    expect(PROVIDER_DEFAULT_MODELS.gemini).toBe('gemini-2.5-flash');
    expect(PROVIDER_DEFAULT_MODELS.anthropic).toBe('claude-3-5-sonnet-20241022');
    expect(PROVIDER_DEFAULT_MODELS.openai).toBe('gpt-5.6-sol');
    expect(PROVIDER_DEFAULT_MODELS.cline).toBeUndefined();
    expect(PROVIDER_DEFAULT_MODELS.ollama).toBe('llama3.3');
    expect(PROVIDER_DEFAULT_MODELS.openrouter).toBe('anthropic/claude-3.5-sonnet');
    expect(PROVIDER_DEFAULT_MODELS.opencode).toBe('claude-fable-5');
  });

  it('defaults saved provider to antigravity and normalizes legacy cline provider', () => {
    expect(normalizePersistedProvider(null)).toBe('antigravity');
    expect(normalizePersistedProvider('cline')).toBe('antigravity');
    expect(normalizePersistedProvider('gemini')).toBe('gemini');

    expect(getInitialSavedProviderAndModel()).toEqual({
      savedProvider: 'antigravity',
      savedModel: 'gemini-3.8-flash',
    });

    localStorage.setItem('harni_web_provider', 'cline');
    localStorage.setItem('harni_web_model', 'cline-pass/deepseek-v4-pro');
    expect(getInitialSavedProviderAndModel()).toEqual({
      savedProvider: 'antigravity',
      savedModel: 'gemini-3.8-flash',
    });

    localStorage.setItem('harni_web_provider', 'gemini');
    localStorage.removeItem('harni_web_model');
    expect(getInitialSavedProviderAndModel()).toEqual({
      savedProvider: 'gemini',
      savedModel: 'gemini-2.5-flash',
    });
  });

  it('retrieves server auth token and sets auth headers', () => {
    localStorage.setItem('harni_web_server_auth_token', 'test-token-xyz');
    expect(getServerAuthToken()).toBe('test-token-xyz');

    const headers = getAuthHeaders({ 'Content-Type': 'application/json' });
    expect(headers['Authorization']).toBe('Bearer test-token-xyz');
    expect(headers['X-API-Key']).toBe('test-token-xyz');
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('formats API base URL with current hostname', () => {
    const base = getApiBase();
    expect(base).toContain(':3001');
  });

  describe('syncSessionToDB per-session debounce', () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    const makeSession = (id: string, title: string): ChatSession => ({
      id,
      title,
      status: 'idle',
      messages: [],
      messageCount: 0,
      mode: 'code',
      createdAt: 1,
      updatedAt: 1,
      folderId: 'folder_default',
    });

    it('syncs two different session IDs independently when called within 500ms', async () => {
      vi.useFakeTimers();
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ success: true }), { status: 200 }),
      );

      syncSessionToDB(makeSession('sess_a', 'Session A'));
      await vi.advanceTimersByTimeAsync(100);
      syncSessionToDB(makeSession('sess_b', 'Session B'));

      expect(fetchSpy).not.toHaveBeenCalled();

      // Advance remaining 400ms for sess_a
      await vi.advanceTimersByTimeAsync(400);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body)).id).toBe('sess_a');

      // Advance remaining 100ms for sess_b
      await vi.advanceTimersByTimeAsync(100);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(JSON.parse(String(fetchSpy.mock.calls[1]?.[1]?.body)).id).toBe('sess_b');
    });

    it('debounces repeated updates for the same session ID and supports immediate sync without cancelling other sessions', async () => {
      vi.useFakeTimers();
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ success: true }), { status: 200 }),
      );

      syncSessionToDB(makeSession('sess_1', 'First Title'));
      syncSessionToDB(makeSession('sess_2', 'Session 2'));
      await vi.advanceTimersByTimeAsync(200);

      // Update sess_1 immediately — should flush sess_1 right away without cancelling sess_2
      syncSessionToDB(makeSession('sess_1', 'Immediate Title'), true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body)).title).toBe('Immediate Title');

      await vi.advanceTimersByTimeAsync(350);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(JSON.parse(String(fetchSpy.mock.calls[1]?.[1]?.body)).id).toBe('sess_2');
    });
  });

  describe('safeStorageSet & localStorage overflow protection', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('returns true on successful write and false without throwing on QuotaExceededError', () => {
      expect(safeStorageSet('test_key', 'test_value')).toBe(true);
      expect(localStorage.getItem('test_key')).toBe('test_value');

      const quotaErr = new DOMException('Quota exceeded', 'QuotaExceededError');
      const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw quotaErr;
      });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(() => safeStorageSet('test_key_fail', 'big_value')).not.toThrow();
      expect(safeStorageSet('test_key_fail', 'big_value')).toBe(false);
      expect(setItemSpy).toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalled();
    });

    it('persistGoogleAuthMetadata uses safeStorageSet and does not throw on QuotaExceededError', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      });
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(() =>
        persistGoogleAuthMetadata({
          authenticated: true,
          email: 'user@example.com',
          name: 'User',
        }),
      ).not.toThrow();
    });

    it('saveSessionsToStorage strips attachments[].dataUrl while preserving attachment metadata and original objects', () => {
      const originalDataUrl = 'data:image/png;base64,' + 'A'.repeat(2048);
      const sessions: ChatSession[] = [
        {
          id: 'sess_att_1',
          title: 'Attachment Session',
          status: 'idle',
          mode: 'code',
          createdAt: 1000,
          updatedAt: 2000,
          folderId: 'folder_default',
          messageCount: 1,
          messages: [
            {
              id: 'msg_1',
              role: 'user',
              content: 'Check this image',
              timestamp: 2000,
              attachments: [
                {
                  id: 'att_1',
                  name: 'screenshot.png',
                  size: 12345,
                  type: 'image/png',
                  mimeType: 'image/png',
                  dataUrl: originalDataUrl,
                } as FileAttachment & { mimeType?: string },
              ],
            },
          ],
        },
      ];

      saveSessionsToStorage(sessions, true);

      // In-memory attachment dataUrl must remain intact for active UI rendering
      expect(sessions[0]?.messages?.[0]?.attachments?.[0]?.dataUrl).toBe(originalDataUrl);

      const savedRaw = localStorage.getItem('harni_web_sessions');
      expect(savedRaw).toBeTruthy();
      const saved = JSON.parse(savedRaw!) as Array<{
        messages: Array<{ attachments?: Array<Record<string, unknown>> }>;
      }>;
      const savedAtt = saved[0]?.messages[0]?.attachments?.[0];
      expect(savedAtt).toBeDefined();
      expect(savedAtt?.dataUrl).toBeUndefined();
      expect(savedAtt?.id).toBe('att_1');
      expect(savedAtt?.name).toBe('screenshot.png');
      expect(savedAtt?.type).toBe('image/png');
      expect(savedAtt?.mimeType).toBe('image/png');
      expect(savedAtt?.size).toBe(12345);

      const strippedDirect = stripAttachmentDataUrls(sessions);
      expect(strippedDirect[0]?.messages?.[0]?.attachments?.[0]?.dataUrl).toBeUndefined();
    });

    it('saveSessionsToStorage falls back to pruned sessions (max 6 sessions, max 20 messages, truncated tool output) on QuotaExceededError', () => {
      const longOutput = 'X'.repeat(3000);
      const sessions: ChatSession[] = Array.from({ length: 8 }, (_, sIdx) => ({
        id: `sess_${sIdx}`,
        title: `Session ${sIdx}`,
        status: 'idle',
        mode: 'code',
        createdAt: sIdx + 1,
        updatedAt: (sIdx + 1) * 100,
        folderId: 'folder_default',
        messageCount: 25,
        messages: Array.from({ length: 25 }, (__, mIdx) => ({
          id: `msg_${sIdx}_${mIdx}`,
          role: mIdx % 2 === 0 ? 'assistant' : 'tool',
          content: `Content ${mIdx}`,
          timestamp: mIdx + 1,
          toolResult: {
            isError: false,
            output: longOutput,
          },
        })),
      }));

      let attempt = 0;
      const storedValues: Record<string, string> = {};
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key: string, value: string) => {
        attempt += 1;
        if (attempt === 1) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        storedValues[key] = value;
      });
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(() => saveSessionsToStorage(sessions, true)).not.toThrow();

      const prunedRaw = storedValues['harni_web_sessions'];
      expect(prunedRaw).toBeTruthy();
      const pruned = JSON.parse(prunedRaw!) as ChatSession[];
      // Most recent 6 sessions retained (updatedAt 800..300 => sess_7..sess_2)
      expect(pruned).toHaveLength(6);
      expect(pruned[0]?.id).toBe('sess_7');
      expect(pruned[5]?.id).toBe('sess_2');
      // Each session retains at most 20 messages and truncates long tool output
      expect(pruned[0]?.messages).toHaveLength(20);
      expect(pruned[0]?.messages?.[0]?.id).toBe('msg_7_5');
      const output = String(pruned[0]?.messages?.[0]?.toolResult?.output ?? '');
      expect(output.length).toBeLessThan(longOutput.length);
      expect(output).toContain('[truncated]');
    });

    it('saveSessionsToStorage never throws even if all fallback writes fail', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      });
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const sessions: ChatSession[] = [
        {
          id: 'sess_fail',
          title: 'Fail',
          status: 'idle',
          mode: 'code',
          createdAt: 1,
          updatedAt: 1,
          folderId: 'folder_default',
          messageCount: 0,
          messages: [],
        },
      ];

      expect(() => saveSessionsToStorage(sessions, true)).not.toThrow();
    });
  });

  describe('generateClientId & isTrustedOAuthOrigin', () => {
    it('generates unique prefixed client IDs', () => {
      const a = generateClientId('session');
      const b = generateClientId('session');
      expect(a.startsWith('session_')).toBe(true);
      expect(b.startsWith('session_')).toBe(true);
      expect(a).not.toBe(b);
    });

    it('accepts trusted local/same origins and rejects untrusted origins', () => {
      expect(isTrustedOAuthOrigin(window.location.origin)).toBe(true);
      expect(isTrustedOAuthOrigin('http://localhost:3001')).toBe(true);
      expect(isTrustedOAuthOrigin('http://127.0.0.1:3001')).toBe(true);
      expect(isTrustedOAuthOrigin('http://[::1]:3001')).toBe(true);

      expect(isTrustedOAuthOrigin('https://evil.example')).toBe(false);
      expect(isTrustedOAuthOrigin('null')).toBe(false);
      expect(isTrustedOAuthOrigin('javascript://localhost')).toBe(false);
      expect(isTrustedOAuthOrigin('file:///etc/passwd')).toBe(false);
      expect(isTrustedOAuthOrigin('')).toBe(false);
    });

    it('uses HTTPS origin under https:, strips auth headers on cross-origin apiFetch, and URL-encodes DB route IDs', async () => {
      const origLocation = window.location;
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: {
          ...origLocation,
          protocol: 'https:',
          origin: 'https://harni.example.com',
          hostname: 'harni.example.com',
          host: 'harni.example.com',
        },
      });
      try {
        expect(getApiBase()).toBe('https://harni.example.com');
      } finally {
        Object.defineProperty(window, 'location', {
          configurable: true,
          value: origLocation,
        });
      }

      localStorage.setItem('harni_web_server_auth_token', 'secret-tok');
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response('{}', { status: 200 }),
      );
      try {
        await apiFetch('https://third-party.example.com/data');
        const thirdPartyHeaders = fetchSpy.mock.calls[0]?.[1]?.headers as Record<string, string> | undefined;
        expect(thirdPartyHeaders?.Authorization).toBeUndefined();
        expect(thirdPartyHeaders?.['X-API-Key']).toBeUndefined();

        await deleteSessionFromDB('sess/a b');
        await deleteFolderFromDB('fold/x y');
        await clearMessagesInDB('sess?id=1');
        expect(String(fetchSpy.mock.calls[1]?.[0])).toContain('/api/db/sessions/sess%2Fa%20b');
        expect(String(fetchSpy.mock.calls[2]?.[0])).toContain('/api/db/folders/fold%2Fx%20y');
        expect(String(fetchSpy.mock.calls[3]?.[0])).toContain('/api/db/sessions/sess%3Fid%3D1/messages');
      } finally {
        fetchSpy.mockRestore();
      }
    });
  });
});
