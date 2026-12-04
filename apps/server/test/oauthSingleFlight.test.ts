import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { OpenAIAuthPage } from '../src/services/openaiAuthPage.js';
import { AnthropicAuthPage } from '../src/services/anthropicAuthPage.js';
import type { DBService } from '../src/services/dbService.js';

describe('OAuth Token Refresh Single-Flight Mutex', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    (OpenAIAuthPage as unknown as { refreshInFlight: unknown }).refreshInFlight = null;
    (AnthropicAuthPage as unknown as { refreshInFlight: unknown }).refreshInFlight = null;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('OpenAIAuthPage.ensureSession executes only 1 fetch for 3 concurrent refresh calls', async () => {
    let currentPayload = {
      accessToken: 'old_openai_access',
      refreshToken: 'openai_refresh_1',
      expiresAt: Date.now() - 60_000,
      accountId: 'acct_123',
    };

    const mockDb = {
      getOAuthPayload: vi.fn((provider: string) =>
        provider === 'openai' ? { ...currentPayload } : null,
      ),
      setApiKey: vi.fn((_key: string, val: string) => {
        const parsed = JSON.parse(val);
        currentPayload = {
          accessToken: parsed.accessToken,
          refreshToken: parsed.refreshToken,
          expiresAt: parsed.expiresAt,
          accountId: parsed.accountId,
        };
      }),
    } as unknown as DBService;

    const fetchMock = vi.fn().mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 30));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'new_openai_access',
          refresh_token: 'openai_refresh_2',
          expires_in: 3600,
        }),
      };
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const [r1, r2, r3] = await Promise.all([
      OpenAIAuthPage.ensureSession(mockDb),
      OpenAIAuthPage.ensureSession(mockDb),
      OpenAIAuthPage.ensureSession(mockDb),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r1).toEqual({ accessToken: 'new_openai_access', accountId: 'acct_123' });
    expect(r2).toEqual({ accessToken: 'new_openai_access', accountId: 'acct_123' });
    expect(r3).toEqual({ accessToken: 'new_openai_access', accountId: 'acct_123' });
  });

  it('AnthropicAuthPage.ensureSession executes only 1 fetch for 3 concurrent refresh calls', async () => {
    let currentPayload = {
      accessToken: 'old_claude_access',
      refreshToken: 'claude_refresh_1',
      expiresAt: Date.now() - 60_000,
    };

    const mockDb = {
      getOAuthPayload: vi.fn((provider: string) =>
        provider === 'anthropic' ? { ...currentPayload } : null,
      ),
      setApiKey: vi.fn((_key: string, val: string) => {
        const parsed = JSON.parse(val);
        currentPayload = {
          accessToken: parsed.accessToken,
          refreshToken: parsed.refreshToken,
          expiresAt: parsed.expiresAt,
        };
      }),
    } as unknown as DBService;

    const fetchMock = vi.fn().mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 30));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'new_claude_access',
          refresh_token: 'claude_refresh_2',
          expires_in: 3600,
        }),
      };
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const [r1, r2, r3] = await Promise.all([
      AnthropicAuthPage.ensureSession(mockDb),
      AnthropicAuthPage.ensureSession(mockDb),
      AnthropicAuthPage.ensureSession(mockDb),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r1).toEqual({ accessToken: 'new_claude_access' });
    expect(r2).toEqual({ accessToken: 'new_claude_access' });
    expect(r3).toEqual({ accessToken: 'new_claude_access' });
  });

  it('OpenAIAuthPage.closeCallbackServer() can be called safely when idle and closes an active callback server', async () => {
    // Safe no-op when no callback server is running
    expect(() => OpenAIAuthPage.closeCallbackServer()).not.toThrow();

    const mockDb = {
      getOAuthPayload: vi.fn(() => null),
      setApiKey: vi.fn(),
    } as unknown as DBService;

    try {
      const authUrl = await OpenAIAuthPage.beginLogin(mockDb);
      expect(authUrl).toContain('/oauth/authorize');

      const internal = OpenAIAuthPage as unknown as {
        callbackServer: { address: () => { address: string; port: number } | string | null; listening: boolean } | null;
        callbackServerTimer: NodeJS.Timeout | null;
      };
      expect(internal.callbackServer).not.toBeNull();
      expect(internal.callbackServer?.listening).toBe(true);
      expect(internal.callbackServer?.address()).toMatchObject({ address: '127.0.0.1' });
      expect(internal.callbackServerTimer).not.toBeNull();

      OpenAIAuthPage.closeCallbackServer();
      expect(internal.callbackServer).toBeNull();
      expect(internal.callbackServerTimer).toBeNull();

      // Idempotent second close call
      expect(() => OpenAIAuthPage.closeCallbackServer()).not.toThrow();
    } finally {
      OpenAIAuthPage.closeCallbackServer();
    }
  });
});
