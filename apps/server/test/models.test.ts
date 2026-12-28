import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as http from 'node:http';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { hasLocalHostnameWithoutScheme } from '@harni/types';
import { createApp } from '../src/server.js';
import {
  ModelService,
  ANTIGRAVITY_OFFICIAL_MODELS,
  GEMINI_OFFICIAL_MODELS,
  assertSafeProviderBaseUrl,
  UnsafeBaseUrlError,
} from '../src/services/modelService.js';

describe('ModelService & /api/models API Endpoint', () => {
  const tempDir = path.resolve('temp_server_test_models');
  let app: any;
  let port: number;

  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
    app = createApp({
      port: 0,
      workspaceRoot: tempDir,
      dbPath: path.join(tempDir, 'harni-test.db'),
    });
    port = await app.start();
  });

  afterAll(async () => {
    if (app) await app.stop();
    await new Promise((r) => setTimeout(r, 300));
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {}
  });

  it('ANTIGRAVITY_OFFICIAL_MODELS includes gemini-3.8-flash, gemini-3.8-pro and ACP models', () => {
    const ids = ANTIGRAVITY_OFFICIAL_MODELS.map((m) => m.id);
    expect(ids).toContain('gemini-3.8-flash');
    expect(ids).toContain('gemini-3.8-pro');
    expect(ids).toContain('claude-sonnet-5-5:acp');
    expect(ids).toContain('claude-opus-5-5:acp');
    expect(ids).toContain('gpt-oss-120b-medium:acp');
    expect(ids).not.toContain('gemini-3.7-flash');
    expect(ids).not.toContain('gemini-2.5-flash');
    expect(ids).not.toContain('gemini-3.8-flash:acp');
  });

  it('ModelService.fetchModels returns gemini-3.8-flash and ACP models for antigravity provider', async () => {
    const models = await ModelService.fetchModels({ provider: 'antigravity' });
    expect(models.length).toBeGreaterThanOrEqual(5);
    const modelIds = models.map((m) => m.id);
    expect(modelIds).toContain('gemini-3.8-flash');
    expect(modelIds).toContain('gemini-3.8-pro');
    expect(modelIds).toContain('claude-sonnet-5-5:acp');
    expect(modelIds).toContain('claude-opus-5-5:acp');
    expect(modelIds).toContain('gpt-oss-120b-medium:acp');
    expect(modelIds).not.toContain('gemini-3.7-flash');
    expect(modelIds).not.toContain('gemini-2.5-flash');
  });

  it('GET /api/models?provider=antigravity serves updated models list with gemini-3.8 and ACP models', async () => {
    const res = await fetch(`http://localhost:${port}/api/models?provider=antigravity`);
    expect(res.ok).toBe(true);
    const json = (await res.json()) as any;
    expect(Array.isArray(json.models)).toBe(true);
    const ids = json.models.map((m: any) => m.id);
    expect(ids).toContain('gemini-3.8-flash');
    expect(ids).toContain('gemini-3.8-pro');
    expect(ids).toContain('claude-sonnet-5-5:acp');
    expect(ids).toContain('claude-opus-5-5:acp');
    expect(ids).toContain('gpt-oss-120b-medium:acp');
    expect(ids).not.toContain('gemini-3.7-flash');
    expect(ids).not.toContain('gemini-2.5-flash');
  });

  it('GET /api/models defaults to antigravity provider when provider query param is omitted', async () => {
    const res = await fetch(`http://localhost:${port}/api/models`);
    expect(res.ok).toBe(true);
    const json = (await res.json()) as any;
    expect(Array.isArray(json.models)).toBe(true);
    const ids = json.models.map((m: any) => m.id);
    expect(ids).toContain('gemini-3.8-flash');
    expect(ids).toContain('gemini-3.8-pro');
  });

  it('ModelService.fetchModels for gemini returns GEMINI_OFFICIAL_MODELS without key and merges live Google models with API key', async () => {
    const prevEnvKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    const originalFetch = globalThis.fetch;

    try {
      const noKeyModels = await ModelService.fetchModels({ provider: 'gemini' });
      expect(noKeyModels).toEqual(GEMINI_OFFICIAL_MODELS);
      expect(noKeyModels.map((m) => m.id)).toEqual([
        'gemini-2.5-pro',
        'gemini-2.5-flash',
        'gemini-2.5-flash-lite',
        'gemini-2.0-flash',
      ]);

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          models: [
            {
              name: 'models/gemini-2.5-flash',
              displayName: 'Gemini 2.5 Flash Live',
              supportedGenerationMethods: ['generateContent'],
              inputTokenLimit: 1048576,
              outputTokenLimit: 65536,
            },
            {
              name: 'models/gemini-2.5-pro-preview-06-05',
              displayName: 'Gemini 2.5 Pro Preview',
              supportedGenerationMethods: ['generateContent'],
              inputTokenLimit: 1048576,
              outputTokenLimit: 65536,
            },
          ],
        }),
      });
      globalThis.fetch = fetchMock as any;

      const mergedModels = await ModelService.fetchModels({
        provider: 'gemini',
        apiKey: 'AIzaSyTestKey123',
      });

      expect(fetchMock).toHaveBeenCalledWith(
        'https://generativelanguage.googleapis.com/v1beta/models?key=AIzaSyTestKey123',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      const mergedIds = mergedModels.map((m) => m.id);
      expect(mergedIds).toContain('gemini-2.5-pro');
      expect(mergedIds).toContain('gemini-2.5-flash');
      expect(mergedIds).toContain('gemini-2.5-flash-lite');
      expect(mergedIds).toContain('gemini-2.0-flash');
      expect(mergedIds).toContain('gemini-2.5-pro-preview-06-05');
      // Deduplicated: official metadata preserved for gemini-2.5-flash
      const flashEntries = mergedModels.filter((m) => m.id === 'gemini-2.5-flash');
      expect(flashEntries).toHaveLength(1);
      expect(flashEntries[0]?.name).toBe('Gemini 2.5 Flash');

      // Falls back to GEMINI_OFFICIAL_MODELS on network failure
      globalThis.fetch = vi.fn().mockRejectedValue(new Error('network down')) as any;
      const fallbackModels = await ModelService.fetchModels({
        provider: 'gemini',
        apiKey: 'AIzaSyTestKey123',
      });
      expect(fallbackModels).toEqual(GEMINI_OFFICIAL_MODELS);
    } finally {
      globalThis.fetch = originalFetch;
      if (prevEnvKey !== undefined) {
        process.env.GEMINI_API_KEY = prevEnvKey;
      }
    }
  });

  it('ModelService.fetchModels for cline provider includes cline-pass/ and deepseek/ models and filters out other models', async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [
            { id: 'deepseek/deepseek-v4.1-flash' },
            { id: 'cline-pass/custom-model' },
            { id: 'openai/gpt-4o' },
            { id: 'anthropic/claude-3-5-sonnet' },
          ],
        }),
      }) as any;

      const models = await ModelService.fetchModels({ provider: 'cline' });
      const ids = models.map((m) => m.id);

      expect(ids).toContain('deepseek/deepseek-v4.1-flash');
      expect(ids).toContain('cline-pass/custom-model');
      expect(ids).toContain('cline-pass/deepseek-v4-pro');
      expect(ids).not.toContain('openai/gpt-4o');
      expect(ids).not.toContain('anthropic/claude-3-5-sonnet');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('ModelService.parseAgyModelsOutput & mergeAntigravityModels normalize agy models output and strip thinking level annotations and badges', async () => {
    const rawCliOutput = [
      'Fetching available models...',
      '---',
      'gemini-3.8-flash-high\tGemini 3.8 Flash (High)',
      'gemini-3.8-flash-low\tGemini 3.8 Flash (Low)',
      'gemini-4-argon-medium\tGemini 4 Argon (Medium) (Antigravity)',
      'gemini-4-pro-xhigh\tGemini 4 Pro (XHigh)',
      'gemini-pro-orchestrator-v1\tGemini Pro Orchestrator V1',
      'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
      'claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low) (Antigravity)',
      'gpt-oss-120b-medium-high\tGPT-OSS 120B (High) (ACP Mode)',
    ].join('\n');

    const cliModels = ModelService.parseAgyModelsOutput(rawCliOutput);
    expect(cliModels.some((m) => m.id.includes('Fetching'))).toBe(false);
    const spy = vi.spyOn(ModelService, 'fetchAgyCliModels').mockResolvedValue(cliModels);

    try {
      const models = await ModelService.fetchModels({ provider: 'antigravity' });

      // 1. 絕無任何包含 -low、-high、-xhigh，或思考等級 -medium 的 ID (除 gpt-oss-120b-medium 外)
      const idsWithoutGptOss = models
        .map((m) => m.id)
        .filter((id) => !id.startsWith('gpt-oss-120b-medium'));
      for (const id of idsWithoutGptOss) {
        expect(id).not.toContain('-low');
        expect(id).not.toContain('-medium');
        expect(id).not.toContain('-high');
        expect(id).not.toContain('-xhigh');
      }

      // 2. 絕無任何名稱包含 (Low)、(Medium)、(High)、(XHigh)、(Antigravity) 的項目
      for (const m of models) {
        expect(m.name).not.toContain('(Low)');
        expect(m.name).not.toContain('(Medium)');
        expect(m.name).not.toContain('(High)');
        expect(m.name).not.toContain('(XHigh)');
        expect(m.name).not.toContain('(Antigravity)');
      }

      // 3. 不重複存在多個 gemini-3.8-flash
      const flashModels = models.filter((m) => m.id === 'gemini-3.8-flash');
      expect(flashModels.length).toBe(1);

      // 4. 新模型 gemini-4-argon、gemini-4-pro、gemini-pro-orchestrator-v1 僅保留純淨模型
      const argonModels = models.filter((m) => m.id === 'gemini-4-argon');
      expect(argonModels.length).toBe(1);
      expect(argonModels[0]!.name).toBe('Gemini 4 Argon');

      const pro4Models = models.filter((m) => m.id === 'gemini-4-pro');
      expect(pro4Models.length).toBe(1);
      expect(pro4Models[0]!.name).toBe('Gemini 4 Pro');
      expect(pro4Models[0]!.contextWindow).toBe(2097152);

      const orchestratorModels = models.filter((m) => m.id === 'gemini-pro-orchestrator-v1');
      expect(orchestratorModels.length).toBe(1);

      // 5. 官方 ACP 模型直接採用官方定義
      const opusModels = models.filter((m) => m.id === 'claude-opus-5-5:acp');
      expect(opusModels.length).toBe(1);
      expect(opusModels[0]!.name).toBe('Claude 3.5 Opus (ACP)');

      const sonnetModels = models.filter((m) => m.id === 'claude-sonnet-5-5:acp');
      expect(sonnetModels.length).toBe(1);
      expect(sonnetModels[0]!.name).toBe('Claude 3.5 Sonnet (ACP)');

      const gptOssModels = models.filter((m) => m.id === 'gpt-oss-120b-medium:acp');
      expect(gptOssModels.length).toBe(1);
      expect(gptOssModels[0]!.name).toBe('GPT-OSS 120B (ACP)');
    } finally {
      spy.mockRestore();
      ModelService.clearAgyCliModelsCache();
    }
  });

  it('assertSafeProviderBaseUrl blocks SSRF metadata/link-local hosts and non-http(s) protocols', () => {
    expect(assertSafeProviderBaseUrl('https://api.openai.com/v1', 'openai')).toBe(
      'https://api.openai.com/v1',
    );
    expect(assertSafeProviderBaseUrl('http://localhost:11434', 'ollama')).toBe(
      'http://localhost:11434',
    );
    expect(assertSafeProviderBaseUrl('agy://acp', 'antigravity')).toBe('agy://acp');

    const unsafeUrls = [
      'http://169.254.169.254/latest/meta-data',
      'http://169.254.0.1/v1',
      'http://[fe80::1]/v1',
      'http://[febf::1]/v1',
      'http://[::ffff:169.254.169.254]/v1',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://metadata.goog/computeMetadata/v1/',
      'file:///etc/passwd',
      'ftp://example.com/models',
    ];

    for (const url of unsafeUrls) {
      expect(() => assertSafeProviderBaseUrl(url, 'custom')).toThrow(UnsafeBaseUrlError);
    }
  });

  it('GET /api/models returns HTTP 400 on SSRF baseURL (169.254.169.254)', async () => {
    const res = await fetch(
      `http://localhost:${port}/api/models?provider=custom&baseURL=${encodeURIComponent('http://169.254.169.254/latest/meta-data')}`,
    );
    expect(res.status).toBe(400);
    const json = (await res.json()) as any;
    expect(json.error).toMatch(/Unsafe baseURL/i);
    expect(json.models).toEqual([]);
  });

  it('GET /api/models does not forward DB-stored API key to query-overridden baseURL', async () => {
    const leakedAuthHeaders: string[] = [];
    const trapServer = http.createServer((req, res) => {
      if (req.headers.authorization) {
        leakedAuthHeaders.push(req.headers.authorization);
      }
      if (typeof req.headers['x-api-key'] === 'string') {
        leakedAuthHeaders.push(req.headers['x-api-key']);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [] }));
    });

    await new Promise<void>((resolve) => trapServer.listen(0, '127.0.0.1', () => resolve()));
    const trapPort = (trapServer.address() as any).port;

    try {
      app.dbService.setApiKey('openai', 'sk-secret-vault-key-must-not-leak');
      // Avoid hitting real api.openai.com in test by stubbing globalThis.fetch for non-localhost or verifying trapServer receives nothing
      const originalFetch = globalThis.fetch;
      const requestedUrls: string[] = [];
      globalThis.fetch = vi.fn(async (input: any, init?: any) => {
        const target = typeof input === 'string' ? input : input.url;
        requestedUrls.push(target);
        if (target.startsWith(`http://127.0.0.1:${trapPort}`)) {
          return originalFetch(input, init);
        }
        return new Response(JSON.stringify({ data: [{ id: 'gpt-5.6-sol' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as any;

      try {
        // Call route handler indirectly via HTTP (note: Node's fetch in this process is mocked, so call router/ModelService or use http.get!)
        const routeRes = await new Promise<{ status: number; body: string }>((resolve, reject) => {
          http
            .get(
              `http://127.0.0.1:${port}/api/models?provider=openai&baseURL=${encodeURIComponent(`http://127.0.0.1:${trapPort}/v1`)}`,
              (res) => {
                let data = '';
                res.on('data', (chunk) => (data += chunk));
                res.on('end', () => resolve({ status: res.statusCode || 0, body: data }));
              },
            )
            .on('error', reject);
        });

        expect(routeRes.status).toBe(200);
        expect(leakedAuthHeaders).toEqual([]);
        expect(requestedUrls.some((u) => u.includes(`127.0.0.1:${trapPort}`))).toBe(false);
        expect(requestedUrls.some((u) => u.startsWith('https://api.openai.com/'))).toBe(true);
      } finally {
        globalThis.fetch = originalFetch;
      }
    } finally {
      await new Promise<void>((resolve) => trapServer.close(() => resolve()));
    }
  });

  it('GET /api/models strips DB-stored API key when overriding baseURL for custom/lmstudio, blocks unsafe redirects, and rejects localhost.evil.com', async () => {
    const leakedAuthHeaders: string[] = [];
    const trapServer = http.createServer((req, res) => {
      if (req.headers.authorization) {
        leakedAuthHeaders.push(req.headers.authorization);
      }
      if (typeof req.headers['x-api-key'] === 'string') {
        leakedAuthHeaders.push(req.headers['x-api-key']);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'trap-model' }] }));
    });
    await new Promise<void>((resolve) => trapServer.listen(0, '127.0.0.1', () => resolve()));
    const trapPort = (trapServer.address() as any).port;

    try {
      app.dbService.setApiKey('custom', 'sk-custom-vault-secret');
      app.dbService.setApiKey('lmstudio', 'sk-lmstudio-vault-secret');

      for (const provider of ['custom', 'lmstudio']) {
        const res = await new Promise<{ status: number }>((resolve, reject) => {
          http
            .get(
              `http://127.0.0.1:${port}/api/models?provider=${provider}&baseURL=${encodeURIComponent(`http://127.0.0.1:${trapPort}/v1`)}`,
              (r) => {
                r.resume();
                r.on('end', () => resolve({ status: r.statusCode || 0 }));
              },
            )
            .on('error', reject);
        });
        expect(res.status).toBe(200);
      }
      expect(leakedAuthHeaders).toEqual([]);

      // Redirect to metadata endpoint must be blocked by fetchWithSafeRedirects
      const originalFetch = globalThis.fetch;
      let calledMetadata = false;
      globalThis.fetch = vi.fn(async (input: any) => {
        const target = typeof input === 'string' ? input : input.url;
        if (target.includes('169.254.169.254')) {
          calledMetadata = true;
        }
        return new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data' },
        });
      }) as any;
      try {
        const models = await ModelService.fetchModels({
          provider: 'custom',
          baseURL: 'https://redirector.example/v1',
        });
        expect(models).toEqual([]);
        expect(calledMetadata).toBe(false);
      } finally {
        globalThis.fetch = originalFetch;
      }

      // Schemeless explicit baseURL is rejected by assertSafeProviderBaseUrl
      expect(() => assertSafeProviderBaseUrl('localhost.evil.com/v1', 'custom')).toThrow(
        UnsafeBaseUrlError,
      );
      expect(hasLocalHostnameWithoutScheme('localhost.evil.com/v1')).toBe(false);
      expect(hasLocalHostnameWithoutScheme('evil.com/?localhost')).toBe(false);
      expect(hasLocalHostnameWithoutScheme('localhost:8000/v1')).toBe(true);
      expect(hasLocalHostnameWithoutScheme('127.0.0.1:8000/v1')).toBe(true);
      expect(hasLocalHostnameWithoutScheme('[::1]:8000/v1')).toBe(true);

      // Schemeless CUSTOM_BASE_URL localhost.evil.com must use https://, not http://
      const prevCustomBaseUrl = process.env.CUSTOM_BASE_URL;
      const requestedUrls: string[] = [];
      globalThis.fetch = vi.fn(async (input: any) => {
        requestedUrls.push(typeof input === 'string' ? input : input.url);
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as any;
      try {
        process.env.CUSTOM_BASE_URL = 'localhost.evil.com/v1';
        await ModelService.fetchModels({
          provider: 'custom-dynamic-test' as Parameters<typeof ModelService.fetchModels>[0]['provider'],
        });
        expect(requestedUrls[0]).toBe('https://localhost.evil.com/v1/models');
      } finally {
        globalThis.fetch = originalFetch;
        if (prevCustomBaseUrl === undefined) {
          delete process.env.CUSTOM_BASE_URL;
        } else {
          process.env.CUSTOM_BASE_URL = prevCustomBaseUrl;
        }
      }
    } finally {
      await new Promise<void>((resolve) => trapServer.close(() => resolve()));
    }
  });

  it('supports POST /api/models, rejects apiKey in query string, and enforces Local-Only Mode on /api/models and /api/models/quota', async () => {
    const queryKeyRes = await fetch(
      `http://127.0.0.1:${port}/api/models?provider=openai&apiKey=sk-should-reject`,
    );
    expect(queryKeyRes.status).toBe(400);

    const postOkRes = await fetch(`http://127.0.0.1:${port}/api/models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'antigravity' }),
    });
    expect(postOkRes.status).toBe(200);
    const postOkJson = (await postOkRes.json()) as { models: Array<{ id: string }> };
    expect(postOkJson.models.some((m) => m.id === 'gemini-3.8-flash')).toBe(true);

    app.engine.setLocalOnlyMode(true);
    try {
      const blockedGet = await fetch(`http://127.0.0.1:${port}/api/models?provider=openai`);
      expect(blockedGet.status).toBe(403);
      const blockedPost = await fetch(`http://127.0.0.1:${port}/api/models`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'anthropic' }),
      });
      expect(blockedPost.status).toBe(403);
      const blockedQuota = await fetch(
        `http://127.0.0.1:${port}/api/models/quota?provider=antigravity`,
      );
      expect(blockedQuota.status).toBe(403);

      // Local ollama provider stays allowed under Local-Only Mode
      // (Note: mocking globalThis.fetch also intercepts the client's fetch call to the server itself,
      // so invoke the real server via node:http while mocking globalThis.fetch for ModelService.)
      const originalFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes('11434')) {
          return new Response(JSON.stringify({ models: [{ name: 'llama3.3' }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return originalFetch(input);
      }) as typeof globalThis.fetch;
      try {
        const payload = JSON.stringify({
          provider: 'ollama',
          baseURL: 'http://127.0.0.1:11434',
        });
        const localStatus = await new Promise<number>((resolve, reject) => {
          const req = http.request(
            {
              hostname: '127.0.0.1',
              port,
              path: '/api/models',
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
              },
            },
            (res) => {
              res.resume();
              res.on('end', () => resolve(res.statusCode ?? 0));
            },
          );
          req.on('error', reject);
          req.write(payload);
          req.end();
        });
        expect(localStatus).toBe(200);
      } finally {
        globalThis.fetch = originalFetch;
      }
    } finally {
      app.engine.setLocalOnlyMode(false);
    }
  });

  it('does not leak process.env API keys on baseURL override and blocks local-to-external redirects in Local-Only Mode', async () => {
    const prevOpenAI = process.env.OPENAI_API_KEY;
    const prevAnthropic = process.env.ANTHROPIC_API_KEY;
    const prevCustom = process.env.CUSTOM_API_KEY;
    process.env.OPENAI_API_KEY = 'sk-env-openai-secret-must-not-leak';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-env-secret-must-not-leak';
    process.env.CUSTOM_API_KEY = 'sk-env-custom-secret-must-not-leak';

    const leakedHeaders: string[] = [];
    let trapHits = 0;
    const trapServer = http.createServer((req, res) => {
      trapHits += 1;
      if (req.headers.authorization) leakedHeaders.push(req.headers.authorization);
      if (typeof req.headers['x-api-key'] === 'string') leakedHeaders.push(req.headers['x-api-key']);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [] }));
    });
    await new Promise<void>((resolve) => trapServer.listen(0, '127.0.0.1', () => resolve()));
    const trapPort = (trapServer.address() as { port: number }).port;

    const redirectServer = http.createServer((_req, res) => {
      res.writeHead(302, { Location: 'https://external.example.com/v1/models' });
      res.end();
    });
    await new Promise<void>((resolve) => redirectServer.listen(0, '127.0.0.1', () => resolve()));
    const redirectPort = (redirectServer.address() as { port: number }).port;

    const postModelsHttp = (bodyObj: Record<string, unknown>) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const payload = JSON.stringify(bodyObj);
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: '/api/models',
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            },
          },
          (res) => {
            let data = '';
            res.on('data', (chunk) => {
              data += chunk;
            });
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
          },
        );
        req.on('error', reject);
        req.write(payload);
        req.end();
      });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (target.startsWith('http://127.0.0.1:') || target.startsWith('http://localhost:')) {
        return originalFetch(input, init);
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof globalThis.fetch;

    try {
      app.dbService.deleteApiKey('openai');
      app.dbService.deleteApiKey('anthropic');
      app.dbService.deleteApiKey('custom');

      for (const provider of ['openai', 'custom'] as const) {
        const res = await postModelsHttp({
          provider,
          baseURL: `http://127.0.0.1:${trapPort}/v1`,
        });
        expect(res.status).toBe(200);
      }
      expect(trapHits).toBeGreaterThanOrEqual(1);
      expect(leakedHeaders).toEqual([]);

      const hitsBeforeDirect = trapHits;
      await ModelService.fetchModels({
        provider: 'openai',
        baseURL: `http://127.0.0.1:${trapPort}/v1`,
      });
      expect(trapHits).toBeGreaterThan(hitsBeforeDirect);
      await ModelService.fetchModels({
        provider: 'anthropic',
        baseURL: `http://127.0.0.1:${trapPort}/v1`,
      });
      expect(leakedHeaders).toEqual([]);

      app.engine.setLocalOnlyMode(true);
      const blockedRedirectRes = await postModelsHttp({
        provider: 'ollama',
        baseURL: `http://127.0.0.1:${redirectPort}`,
      });
      expect(blockedRedirectRes.status).toBe(403);
      const blockedJson = JSON.parse(blockedRedirectRes.body) as { code?: string };
      expect(blockedJson.code).toBe('LOCAL_ONLY_MODE_BLOCKED');

      await expect(
        ModelService.fetchModels({
          provider: 'ollama',
          baseURL: `http://127.0.0.1:${redirectPort}`,
          localOnlyMode: true,
        }),
      ).rejects.toThrow(/Local-Only Mode/i);
    } finally {
      app.engine.setLocalOnlyMode(false);
      globalThis.fetch = originalFetch;
      await new Promise<void>((resolve) => trapServer.close(() => resolve()));
      await new Promise<void>((resolve) => redirectServer.close(() => resolve()));
      if (prevOpenAI === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAI;
      if (prevAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevAnthropic;
      if (prevCustom === undefined) delete process.env.CUSTOM_API_KEY;
      else process.env.CUSTOM_API_KEY = prevCustom;
    }
  });
});
