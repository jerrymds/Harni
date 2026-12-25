import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  DecisionModelPublicConfig,
  DecisionStatsSnapshot,
  DecisionTestResult,
} from '@harni/types';
import {
  DEFAULT_DECISION_BASE_URL,
  DEFAULT_DECISION_MIN_CONFIDENCE,
  DEFAULT_DECISION_MODEL,
  DEFAULT_DECISION_TIMEOUT_MS,
} from '@harni/types';
import { createApp, type AppInstance } from '../src/server.js';
import { DBService } from '../src/services/dbService.js';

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
      authMode: 'x-goog-api-key',
      useSharedProviderKey: true,
      useSharedGeminiKey: true,
      sharedKeyProvider: 'gemini',
      hasOwnApiKey: false,
      hasSharedProviderKey: false,
      hasSharedGeminiKey: false,
      requiresApiKey: true,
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
      authMode: 'x-goog-api-key',
      useSharedProviderKey: false,
      useSharedGeminiKey: false,
      sharedKeyProvider: 'gemini',
      hasOwnApiKey: true,
      hasSharedProviderKey: false,
      hasSharedGeminiKey: false,
      requiresApiKey: true,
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
      provider: 'gemini',
      authMode: 'x-goog-api-key',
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

  it('isolates credentials per provider and syncs OpenRouter shared credentials', async () => {
    // 1. Save Gemini key under decision-model
    const saveGeminiRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        provider: 'gemini',
        useSharedProviderKey: false,
        apiKey: 'gemini-own-key-isolated',
      }),
    });
    expect(saveGeminiRes.status).toBe(200);
    expect(app!.dbService.getApiKey('decision-model', { oauthFallback: false })).toBe(
      'gemini-own-key-isolated',
    );

    // 2. Switch to TypeSafe with its own key — Gemini key must remain isolated
    const saveTsRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        provider: 'typesafe',
        apiKey: 'typesafe-own-key',
      }),
    });
    expect(saveTsRes.status).toBe(200);
    const tsData = (await saveTsRes.json()) as DecisionModelPublicConfig;
    expect(tsData.provider).toBe('typesafe');
    expect(tsData.baseURL).toBe('https://api.typesafe.ai');
    expect(tsData.model).toBe('jev-latest');
    expect(tsData.authMode).toBe('bearer');
    expect(tsData.sharedKeyProvider).toBeNull();
    expect(tsData.hasOwnApiKey).toBe(true);
    expect(tsData.effectiveAvailable).toBe(true);
    expect(app!.dbService.getApiKey('decision-model:typesafe', { oauthFallback: false })).toBe(
      'typesafe-own-key',
    );
    expect(app!.dbService.getApiKey('decision-model', { oauthFallback: false })).toBe(
      'gemini-own-key-isolated',
    );

    // 3. Switch to OpenRouter and verify shared key sync via /api/credentials
    const saveOrRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        provider: 'openrouter',
      }),
    });
    expect(saveOrRes.status).toBe(200);
    const orBefore = (await saveOrRes.json()) as DecisionModelPublicConfig;
    expect(orBefore.sharedKeyProvider).toBe('openrouter');
    expect(orBefore.useSharedProviderKey).toBe(true);
    expect(orBefore.hasSharedProviderKey).toBe(false);
    expect(orBefore.effectiveAvailable).toBe(false);

    await fetch(`http://127.0.0.1:${port}/api/credentials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'openrouter',
        apiKey: 'sk-or-shared-secret',
      }),
    });
    const orAfterSet = (await (
      await fetch(`http://127.0.0.1:${port}/api/decision/settings`)
    ).json()) as DecisionModelPublicConfig;
    expect(orAfterSet.hasSharedProviderKey).toBe(true);
    expect(orAfterSet.effectiveAvailable).toBe(true);

    await fetch(`http://127.0.0.1:${port}/api/credentials/openrouter`, {
      method: 'DELETE',
    });
    const orAfterDel = (await (
      await fetch(`http://127.0.0.1:${port}/api/decision/settings`)
    ).json()) as DecisionModelPublicConfig;
    expect(orAfterDel.hasSharedProviderKey).toBe(false);
    expect(orAfterDel.effectiveAvailable).toBe(false);
  });

  it('validates Microsoft Foundry baseURL/authMode and supports keyless Ollama in Local-Only Mode', async () => {
    // 1. Microsoft Foundry requires non-empty baseURL when enabled or tested
    const msMissingUrlSave = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        provider: 'microsoft',
        baseURL: '',
      }),
    });
    expect(msMissingUrlSave.status).toBe(400);

    const msMissingUrlTest = await fetch(`http://127.0.0.1:${port}/api/decision/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'microsoft',
        apiKey: 'azure-key',
      }),
    });
    expect(msMissingUrlTest.status).toBe(400);

    const invalidAuthRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'microsoft',
        baseURL: 'https://foundry.services.ai.azure.com',
        authMode: 'invalid-auth',
      }),
    });
    expect(invalidAuthRes.status).toBe(400);

    const msValidSave = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        provider: 'microsoft',
        baseURL: 'https://foundry.services.ai.azure.com',
        authMode: 'api-key',
        apiKey: 'azure-foundry-key',
      }),
    });
    expect(msValidSave.status).toBe(200);
    const msSaved = (await msValidSave.json()) as DecisionModelPublicConfig;
    expect(msSaved.provider).toBe('microsoft');
    expect(msSaved.authMode).toBe('api-key');
    expect(msSaved.effectiveAvailable).toBe(true);

    // 2. Ollama keyless in Local-Only Mode
    await fetch(`http://127.0.0.1:${port}/api/db/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ local_only_mode: 'true' }),
    });

    try {
      const saveOllamaRes = await fetch(`http://127.0.0.1:${port}/api/decision/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          provider: 'ollama',
          apiKey: '',
        }),
      });
      expect(saveOllamaRes.status).toBe(200);
      const ollamaData = (await saveOllamaRes.json()) as DecisionModelPublicConfig;
      expect(ollamaData.provider).toBe('ollama');
      expect(ollamaData.authMode).toBe('none');
      expect(ollamaData.requiresApiKey).toBe(false);
      expect(ollamaData.blockedByLocalOnly).toBe(false);
      expect(ollamaData.effectiveAvailable).toBe(true);

      const testSpy = vi
        .spyOn(app!.engine, 'testDecisionConnection')
        .mockResolvedValueOnce({
          ok: true,
          model: 'd1',
          latencyMs: 12,
        });

      const ollamaTestRes = await fetch(`http://127.0.0.1:${port}/api/decision/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'ollama' }),
      });
      expect(ollamaTestRes.status).toBe(200);
      expect(testSpy).toHaveBeenCalledWith({
        provider: 'ollama',
        authMode: 'none',
        baseURL: 'http://127.0.0.1:11434',
        model: 'd1',
      });
    } finally {
      await fetch(`http://127.0.0.1:${port}/api/db/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ local_only_mode: 'false' }),
      });
    }
  });

  it('persists decision execution stats in SQLite, validates limit, enforces 50-event cap, and resets', async () => {
    // 1. Reset first to isolate from earlier test calls
    const initialResetRes = await fetch(`http://127.0.0.1:${port}/api/decision/stats/reset`, {
      method: 'POST',
    });
    expect(initialResetRes.status).toBe(200);
    const emptySnapshot = (await initialResetRes.json()) as DecisionStatsSnapshot;
    expect(emptySnapshot.totals.totalCalls).toBe(0);
    expect(emptySnapshot.byFeature.connectionTest.totalCalls).toBe(0);
    expect(emptySnapshot.recentEvents).toEqual([]);

    // 2. Reject invalid limit query params
    for (const badLimit of ['0', '201', 'abc', '-5', '10.5']) {
      const badRes = await fetch(
        `http://127.0.0.1:${port}/api/decision/stats?limit=${encodeURIComponent(badLimit)}`,
      );
      expect(badRes.status).toBe(400);
    }

    // 3. Record mixed events including secret in error message and connectionTest
    const service = app!.engine.getDecisionService();
    const baseTs = 1_700_000_000_000;
    service.recordCallEvent({
      feature: 'subagentIntent',
      provider: 'gemini',
      model: 'gemini-decision-2',
      outcome: 'success',
      latencyMs: 40,
      confidence: 0.92,
      detail: 'intent=investigation',
      timestamp: baseTs + 1,
    });
    service.recordCallEvent({
      feature: 'subagentIntent',
      provider: 'gemini',
      model: 'gemini-decision-2',
      outcome: 'fallback',
      latencyMs: 30,
      confidence: 0.62,
      detail: 'intent=general (0.62 < 0.75)',
      timestamp: baseTs + 2,
    });
    service.recordCallEvent({
      feature: 'subagentIntent',
      provider: 'gemini',
      model: 'gemini-decision-2',
      outcome: 'failure',
      latencyMs: 20,
      errorType: 'http_429',
      errorMessage: 'Rate limit exceeded with key sk-ant-abcdefghijklmnop1234',
      timestamp: baseTs + 3,
    });
    service.recordCallEvent({
      feature: 'memoryRerank',
      provider: 'ollama',
      model: 'd1',
      outcome: 'success',
      latencyMs: 50,
      detail: 'kept 3/8 candidates',
      timestamp: baseTs + 4,
    });
    service.recordCallEvent({
      feature: 'memoryRerank',
      provider: 'ollama',
      model: 'd1',
      outcome: 'failure',
      latencyMs: 2500,
      errorType: 'timeout',
      errorMessage: 'ollama Decision request timed out after 2500ms',
      timestamp: baseTs + 5,
    });
    service.recordCallEvent({
      feature: 'connectionTest',
      provider: 'ollama',
      model: 'd1',
      outcome: 'success',
      latencyMs: 12,
      detail: 'probe ok',
      timestamp: baseTs + 6,
    });

    const statsRes = await fetch(`http://127.0.0.1:${port}/api/decision/stats`);
    expect(statsRes.status).toBe(200);
    const rawText = await statsRes.text();
    expect(rawText).not.toContain('sk-ant-abcdefghijklmnop1234');

    const snapshot = JSON.parse(rawText) as DecisionStatsSnapshot;
    expect(snapshot.totals.totalCalls).toBe(5);
    expect(snapshot.totals.successCount).toBe(2);
    expect(snapshot.totals.fallbackCount).toBe(1);
    expect(snapshot.totals.failureCount).toBe(2);
    expect(snapshot.totals.lastErrorType).toBe('timeout');
    expect(snapshot.totals.lastErrorMessage).toContain('timed out');
    expect(snapshot.byFeature.connectionTest.successCount).toBe(1);
    expect(snapshot.byModel.length).toBeGreaterThanOrEqual(3);
    expect(
      snapshot.recentEvents.some((e) => e.errorMessage?.includes('[REDACTED:anthropic-key]')),
    ).toBe(true);

    // 4. Verify SQLite persistence across DBService instances
    const reopened = new DBService({ dbPath });
    try {
      const persisted = reopened.getDecisionStats();
      expect(persisted.totals).toEqual(snapshot.totals);
      expect(persisted.byFeature).toEqual(snapshot.byFeature);
      expect(persisted.recentEvents).toEqual(snapshot.recentEvents);
    } finally {
      reopened.close();
    }

    // 5. Verify 50-event retention cap while totals stay cumulative + ?limit=10
    for (let i = 0; i < 60; i++) {
      service.recordCallEvent({
        feature: 'memoryRerank',
        provider: 'ollama',
        model: 'd1',
        outcome: 'success',
        latencyMs: 10,
        detail: `bulk-${i}`,
        timestamp: baseTs + 100 + i,
      });
    }
    const cappedSnapshot = (await (
      await fetch(`http://127.0.0.1:${port}/api/decision/stats`)
    ).json()) as DecisionStatsSnapshot;
    expect(cappedSnapshot.totals.totalCalls).toBe(65);
    expect(cappedSnapshot.recentEvents).toHaveLength(50);
    expect(cappedSnapshot.recentEvents[0]?.detail).toBe('bulk-59');
    expect(cappedSnapshot.recentEvents[49]?.detail).toBe('bulk-10');

    const limitedSnapshot = (await (
      await fetch(`http://127.0.0.1:${port}/api/decision/stats?limit=10`)
    ).json()) as DecisionStatsSnapshot;
    expect(limitedSnapshot.recentEvents).toHaveLength(10);
    expect(limitedSnapshot.recentEvents[0]?.detail).toBe('bulk-59');
    expect(limitedSnapshot.recentEvents[9]?.detail).toBe('bulk-50');

    // 6. Reset clears SQLite tables
    const resetRes = await fetch(`http://127.0.0.1:${port}/api/decision/stats/reset`, {
      method: 'POST',
    });
    expect(resetRes.status).toBe(200);
    const resetData = (await resetRes.json()) as DecisionStatsSnapshot;
    expect(resetData.totals.totalCalls).toBe(0);
    expect(resetData.byFeature.connectionTest.totalCalls).toBe(0);
    expect(resetData.recentEvents).toEqual([]);
  });
});
