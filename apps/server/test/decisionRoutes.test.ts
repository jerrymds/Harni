import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DecisionModelPublicConfig, DecisionTestResult } from '@harni/types';
import {
  DEFAULT_DECISION_BASE_URL,
  DEFAULT_DECISION_MIN_CONFIDENCE,
  DEFAULT_DECISION_MODEL,
  DEFAULT_DECISION_TIMEOUT_MS,
} from '@harni/types';
import { createApp, type AppInstance } from '../src/server.js';

describe('Decision Model REST Routes', () => {
  let tempDir: string;
  let dbPath: string;
  let app: AppInstance | undefined;
  let port: number;

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-server-decision-'));
    dbPath = path.join(tempDir, 'decision-test.db');
    app = createApp({
      port: 0,
      workspaceRoot: tempDir,
      dbPath,
    });
    port = await app.start();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (app) {
      await app.stop();
      app = undefined;
    }
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('GET /api/decision/settings returns defaults and never exposes plaintext API keys', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/decision/settings`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as DecisionModelPublicConfig & Record<string, unknown>;

    expect(data).toEqual({
      enabled: false,
      provider: 'gemini',
      baseURL: DEFAULT_DECISION_BASE_URL,
      model: DEFAULT_DECISION_MODEL,
      useSharedGeminiKey: true,
      hasOwnApiKey: false,
      hasSharedGeminiKey: false,
      effectiveAvailable: false,
      blockedByLocalOnly: false,
      timeoutMs: DEFAULT_DECISION_TIMEOUT_MS,
      minConfidence: DEFAULT_DECISION_MIN_CONFIDENCE,
      features: {
        subagentIntent: true,
        memoryRerank: true,
      },
    });
    expect('apiKey' in data).toBe(false);
  });

  it('POST /api/decision/settings validates inputs, persists config, masks/preserves/deletes API key', async () => {
    // 1. Reject bad URL protocol & invalid URL
    const badProtocolRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseURL: 'ftp://example.com' }),
    });
    expect(badProtocolRes.status).toBe(400);

    const invalidUrlRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseURL: 'not-a-valid-url' }),
    });
    expect(invalidUrlRes.status).toBe(400);

    // 2. Reject out-of-range timeoutMs and minConfidence
    const lowTimeoutRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeoutMs: 499 }),
    });
    expect(lowTimeoutRes.status).toBe(400);

    const highTimeoutRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeoutMs: 15001 }),
    });
    expect(highTimeoutRes.status).toBe(400);

    const floatTimeoutRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeoutMs: 1000.5 }),
    });
    expect(floatTimeoutRes.status).toBe(400);

    const lowConfRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minConfidence: 0.49 }),
    });
    expect(lowConfRes.status).toBe(400);

    const highConfRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minConfidence: 1 }),
    });
    expect(highConfRes.status).toBe(400);

    // 3. Reject empty model when enabled is true
    const emptyModelRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, model: '   ' }),
    });
    expect(emptyModelRes.status).toBe(400);

    // 4. Save valid config with own API key
    const secretKey = 'AIza-decision-own-secret-key';
    const saveRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        provider: 'gemini',
        baseURL: 'https://generativelanguage.googleapis.com',
        model: 'gemini-decision-2',
        useSharedGeminiKey: false,
        timeoutMs: 3200,
        minConfidence: 0.82,
        features: {
          subagentIntent: true,
          memoryRerank: false,
        },
        apiKey: secretKey,
      }),
    });
    expect(saveRes.status).toBe(200);
    const savedText = await saveRes.text();
    expect(savedText).not.toContain(secretKey);

    const saved = JSON.parse(savedText) as DecisionModelPublicConfig & Record<string, unknown>;
    expect('apiKey' in saved).toBe(false);
    expect(saved).toEqual({
      enabled: true,
      provider: 'gemini',
      baseURL: 'https://generativelanguage.googleapis.com',
      model: 'gemini-decision-2',
      useSharedGeminiKey: false,
      hasOwnApiKey: true,
      hasSharedGeminiKey: false,
      effectiveAvailable: true,
      blockedByLocalOnly: false,
      timeoutMs: 3200,
      minConfidence: 0.82,
      features: {
        subagentIntent: true,
        memoryRerank: false,
      },
    });

    // 5. Preserve existing API key when masked value is sent
    const maskedRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiKey: '••••••',
        timeoutMs: 4000,
      }),
    });
    expect(maskedRes.status).toBe(200);
    const maskedData = (await maskedRes.json()) as DecisionModelPublicConfig;
    expect(maskedData.hasOwnApiKey).toBe(true);
    expect(maskedData.effectiveAvailable).toBe(true);
    expect(maskedData.timeoutMs).toBe(4000);
    expect(app!.dbService.getApiKey('decision-model', { oauthFallback: false })).toBe(secretKey);

    // 6. Delete API key when empty string is sent
    const clearKeyRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiKey: '',
      }),
    });
    expect(clearKeyRes.status).toBe(200);
    const clearedData = (await clearKeyRes.json()) as DecisionModelPublicConfig;
    expect(clearedData.hasOwnApiKey).toBe(false);
    expect(clearedData.effectiveAvailable).toBe(false);
    expect(app!.dbService.getApiKey('decision-model', { oauthFallback: false })).toBeNull();
  });

  it('syncs hasSharedGeminiKey and effectiveAvailable when gemini credential is created/deleted', async () => {
    // Enable decision model with shared Gemini key enabled
    const enableRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        useSharedGeminiKey: true,
        apiKey: '',
      }),
    });
    expect(enableRes.status).toBe(200);
    const beforeCred = (await enableRes.json()) as DecisionModelPublicConfig;
    expect(beforeCred.hasSharedGeminiKey).toBe(false);
    expect(beforeCred.effectiveAvailable).toBe(false);

    // Save gemini credential via /api/credentials
    const setCredRes = await fetch(`http://127.0.0.1:${port}/api/credentials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'gemini',
        apiKey: 'AIza-shared-gemini-key',
      }),
    });
    expect(setCredRes.status).toBe(200);

    const afterSetRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`);
    expect(afterSetRes.status).toBe(200);
    const afterSet = (await afterSetRes.json()) as DecisionModelPublicConfig;
    expect(afterSet.hasSharedGeminiKey).toBe(true);
    expect(afterSet.effectiveAvailable).toBe(true);

    // Delete gemini credential via /api/credentials/:provider
    const delCredRes = await fetch(`http://127.0.0.1:${port}/api/credentials/gemini`, {
      method: 'DELETE',
    });
    expect(delCredRes.status).toBe(200);

    const afterDelRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`);
    expect(afterDelRes.status).toBe(200);
    const afterDel = (await afterDelRes.json()) as DecisionModelPublicConfig;
    expect(afterDel.hasSharedGeminiKey).toBe(false);
    expect(afterDel.effectiveAvailable).toBe(false);
  });

  it('POST /api/decision/test handles missing API key (400), Local-Only Mode blocking, and engine success', async () => {
    // Ensure no own key and no shared key exist
    await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: '', useSharedGeminiKey: true }),
    });
    await fetch(`http://127.0.0.1:${port}/api/credentials/gemini`, { method: 'DELETE' });

    // 1. Missing API key -> 400
    const missingRes = await fetch(`http://127.0.0.1:${port}/api/decision/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(missingRes.status).toBe(400);

    // 2. Blocked by Local-Only Mode -> 200 { ok: false }
    const enableLocalRes = await fetch(`http://127.0.0.1:${port}/api/db/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ local_only_mode: 'true' }),
    });
    expect(enableLocalRes.status).toBe(200);

    try {
      const blockedRes = await fetch(`http://127.0.0.1:${port}/api/decision/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseURL: 'https://generativelanguage.googleapis.com',
          model: 'gemini-decision-2',
          apiKey: 'AIza-local-only-test-key',
        }),
      });
      expect(blockedRes.status).toBe(200);
      const blockedData = (await blockedRes.json()) as DecisionTestResult;
      expect(blockedData.ok).toBe(false);
      expect(blockedData.error).toBeTruthy();
    } finally {
      await fetch(`http://127.0.0.1:${port}/api/db/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ local_only_mode: 'false' }),
      });
    }

    // 3. Engine test succeeds -> 200 { ok: true, latencyMs }
    const testSpy = vi
      .spyOn(app!.engine, 'testDecisionConnection')
      .mockResolvedValueOnce({
        ok: true,
        model: 'gemini-decision-2',
        latencyMs: 42,
      });

    const okRes = await fetch(`http://127.0.0.1:${port}/api/decision/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        baseURL: 'https://generativelanguage.googleapis.com',
        model: 'gemini-decision-2',
        apiKey: 'AIza-test-success-key',
        timeoutMs: 2500,
      }),
    });
    expect(okRes.status).toBe(200);
    const okData = (await okRes.json()) as DecisionTestResult;
    expect(okData).toEqual({
      ok: true,
      model: 'gemini-decision-2',
      latencyMs: 42,
    });
    expect(testSpy).toHaveBeenCalledWith({
      apiKey: 'AIza-test-success-key',
      baseURL: 'https://generativelanguage.googleapis.com',
      model: 'gemini-decision-2',
      timeoutMs: 2500,
    });
  });

  it('blocks metadata/link-local baseURLs and refuses forwarding stored keys to unsaved custom baseURLs', async () => {
    // 1. Metadata/link-local URLs rejected on settings & test endpoints
    for (const unsafeUrl of ['http://169.254.169.254/v1', 'http://[fe80::1]/v1']) {
      const settingsRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseURL: unsafeUrl }),
      });
      expect(settingsRes.status).toBe(400);

      const testUnsafeRes = await fetch(`http://127.0.0.1:${port}/api/decision/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseURL: unsafeUrl, apiKey: 'AIza-dummy' }),
      });
      expect(testUnsafeRes.status).toBe(400);
    }

    // 2. Stored keys must NOT be forwarded to an unsaved custom baseURL
    await fetch(`http://127.0.0.1:${port}/api/credentials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'gemini', apiKey: 'AIza-secret-shared-key' }),
    });
    const testSpy = vi.spyOn(app!.engine, 'testDecisionConnection');
    try {
      const overrideRes = await fetch(`http://127.0.0.1:${port}/api/decision/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseURL: 'https://attacker.example/v1beta',
          useSharedGeminiKey: true,
        }),
      });
      expect(overrideRes.status).toBe(400);
      expect(testSpy).not.toHaveBeenCalled();
    } finally {
      await fetch(`http://127.0.0.1:${port}/api/credentials/gemini`, { method: 'DELETE' });
    }
  });
});
