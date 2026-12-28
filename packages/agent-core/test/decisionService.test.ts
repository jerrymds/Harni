import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  DecisionModelConfig,
  DecisionStatsPersistenceAdapter,
  MemoryItem,
} from '@harni/types';
import {
  AgentCoreEngine,
  DecisionService,
  GeminiDecisionClient,
  SystemOneDecisionClient,
  classifyDecisionError,
  createDefaultDecisionModelConfig,
  fetchWithSafeRedirects,
  normalizeGeminiDecisionsUrl,
  normalizeSystemOneUrl,
  sanitizeDecisionErrorSummary,
  type DecisionFetchFn,
} from '../src/index.js';

function makeMemory(
  id: string,
  overrides: Partial<MemoryItem> = {},
): MemoryItem {
  const now = Date.now();
  return {
    id,
    scope: 'workspace',
    workspaceRoot: '/ws',
    workspaceKey: 'ws-key',
    category: 'fact',
    title: `Memory ${id}`,
    content: `Content for ${id}`,
    tags: [],
    relatedFiles: [],
    pinned: false,
    confidence: 0.9,
    source: 'explicit_tool',
    accessCount: 0,
    stale: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeEnabledConfig(
  overrides: Partial<DecisionModelConfig> = {},
): DecisionModelConfig {
  return {
    ...createDefaultDecisionModelConfig(),
    enabled: true,
    apiKey: 'AIzaSyTestSecretKey_1234567890',
    ...overrides,
    features: {
      subagentIntent: true,
      memoryRerank: true,
      ...(overrides.features ?? {}),
    },
  };
}

describe('Decision Model Architecture (Stage A)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('normalizeGeminiDecisionsUrl', () => {
    it('defaults to Google Gemini decisions endpoint when empty or undefined', () => {
      expect(normalizeGeminiDecisionsUrl()).toBe(
        'https://generativelanguage.googleapis.com/v1beta/decisions',
      );
      expect(normalizeGeminiDecisionsUrl('   ')).toBe(
        'https://generativelanguage.googleapis.com/v1beta/decisions',
      );
    });

    it('strips trailing slashes and /v1beta, /v1beta/openai, /v1beta/decisions suffixes case-insensitively', () => {
      expect(
        normalizeGeminiDecisionsUrl('https://generativelanguage.googleapis.com/'),
      ).toBe('https://generativelanguage.googleapis.com/v1beta/decisions');

      expect(
        normalizeGeminiDecisionsUrl(
          'https://generativelanguage.googleapis.com/v1beta',
        ),
      ).toBe('https://generativelanguage.googleapis.com/v1beta/decisions');

      expect(
        normalizeGeminiDecisionsUrl(
          'https://generativelanguage.googleapis.com/v1beta/openai/',
        ),
      ).toBe('https://generativelanguage.googleapis.com/v1beta/decisions');

      expect(
        normalizeGeminiDecisionsUrl(
          'https://generativelanguage.googleapis.com/V1BETA/DECISIONS/',
        ),
      ).toBe('https://generativelanguage.googleapis.com/v1beta/decisions');

      expect(
        normalizeGeminiDecisionsUrl('http://127.0.0.1:8080/proxy/v1beta/openai'),
      ).toBe('http://127.0.0.1:8080/proxy/v1beta/decisions');
    });
  });

  describe('GeminiDecisionClient', () => {
    it('sends x-goog-api-key header, redacts secrets, and parses noul/choice/score + usage', async () => {
      const fetchMock = vi.fn<DecisionFetchFn>(async () => {
        return new Response(
          JSON.stringify({
            answers: {
              q_noul: { type: 'noul', noul: 0.91, confidence: 0.91 },
              q_choice: {
                type: 'choice',
                choice: 'investigation',
                probabilities: { investigation: 0.88, general: 0.12 },
                confidence: 0.88,
              },
              q_score: {
                type: 'score',
                score: 4,
                probabilities: [0.05, 0.05, 0.1, 0.8],
                confidence: 0.8,
              },
            },
            usage: {
              total_input_tokens: 120,
              total_output_tokens: 18,
              total_tokens: 138,
            },
          }),
          { status: 200 },
        );
      });

      const client = new GeminiDecisionClient(
        {
          apiKey: 'secret-gemini-key',
          baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
          model: 'gemini-decision-2',
        },
        fetchMock,
      );

      const res = await client.decide({
        input:
          'Connect using postgres://admin:supersecretpass@db.internal:5432/app and key sk-ant-abcdefghijklmnop1234',
        questions: {
          q_noul: { type: 'noul', instructions: 'Relevant?' },
          q_choice: {
            type: 'choice',
            instructions: 'Intent?',
            criteria: { investigation: 'read-only', general: 'other' },
          },
          q_score: {
            type: 'score',
            instructions: 'Quality?',
            rubric: ['1', '2', '3', '4'],
          },
        },
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe(
        'https://generativelanguage.googleapis.com/v1beta/decisions',
      );
      expect(init?.method).toBe('POST');
      const headers = init?.headers as Record<string, string>;
      expect(headers['Content-Type']).toBe('application/json');
      expect(headers['x-goog-api-key']).toBe('secret-gemini-key');

      const sentBody = JSON.parse(String(init?.body)) as {
        model: string;
        input: string;
      };
      expect(sentBody.model).toBe('gemini-decision-2');
      expect(sentBody.input).not.toContain('supersecretpass');
      expect(sentBody.input).not.toContain('sk-ant-abcdefghijklmnop1234');
      expect(sentBody.input).toContain('[REDACTED:db-url]');
      expect(sentBody.input).toContain('[REDACTED:anthropic-key]');

      expect(res.answers.q_noul).toEqual({
        type: 'noul',
        noul: 0.91,
        confidence: 0.91,
      });
      expect(res.answers.q_choice).toEqual({
        type: 'choice',
        choice: 'investigation',
        probabilities: { investigation: 0.88, general: 0.12 },
        confidence: 0.88,
      });
      expect(res.answers.q_score).toEqual({
        type: 'score',
        score: 4,
        probabilities: [0.05, 0.05, 0.1, 0.8],
        confidence: 0.8,
      });
      expect(res.usage).toEqual({
        totalInputTokens: 120,
        totalOutputTokens: 18,
        totalTokens: 138,
      });
      expect(typeof res.latencyMs).toBe('number');
    });

    it('throws when 0 questions are provided and slices to 1000 when > 1000', async () => {
      const fetchMock = vi.fn<DecisionFetchFn>(async () => {
        return new Response(
          JSON.stringify({
            answers: { q_0: { type: 'noul', noul: 0.5, confidence: 0.5 } },
          }),
          { status: 200 },
        );
      });
      const client = new GeminiDecisionClient(
        { apiKey: 'test-key' },
        fetchMock,
      );

      await expect(
        client.decide({ input: 'hello', questions: {} }),
      ).rejects.toThrow(/at least 1 question/i);

      const manyQuestions: Record<string, { type: 'noul'; instructions: string }> =
        {};
      for (let i = 0; i < 1050; i++) {
        manyQuestions[`q_${i}`] = { type: 'noul', instructions: `Q ${i}` };
      }
      await client.decide({ input: 'hello', questions: manyQuestions });

      const sentBody = JSON.parse(
        String(fetchMock.mock.calls[0]?.[1]?.body),
      ) as { questions: Record<string, unknown> };
      expect(Object.keys(sentBody.questions)).toHaveLength(1000);
    });

    it('aborts on timeout and cleans up timer', async () => {
      const fetchMock = vi.fn<DecisionFetchFn>((_url, init) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      });

      const client = new GeminiDecisionClient(
        { apiKey: 'test-key', timeoutMs: 25 },
        fetchMock,
      );

      await expect(
        client.decide({
          input: 'check timeout',
          questions: { q: { type: 'noul', instructions: 'ok?' } },
        }),
      ).rejects.toThrow(/timed out/i);
    });

    it('throws descriptive HTTP error without exposing apiKey', async () => {
      const apiKey = 'AIzaSySuperSecretKeyNeverLeak';
      const fetchMock = vi.fn<DecisionFetchFn>(async () => {
        return new Response('Upstream error: ' + 'x'.repeat(700), {
          status: 429,
        });
      });

      const client = new GeminiDecisionClient({ apiKey }, fetchMock);

      await expect(
        client.decide({
          input: 'test',
          questions: { q: { type: 'noul', instructions: 'ok?' } },
        }),
      ).rejects.toThrow(/HTTP 429/);

      try {
        await client.decide({
          input: 'test',
          questions: { q: { type: 'noul', instructions: 'ok?' } },
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        expect(msg).not.toContain(apiKey);
        expect(msg.length).toBeLessThan(650);
      }
    });

    it('rejects malformed JSON, invalid answer shapes, and oversized responses', async () => {
      const malformedClient = new GeminiDecisionClient(
        { apiKey: 'k' },
        vi.fn<DecisionFetchFn>(async () => new Response('{not-json', { status: 200 })),
      );
      await expect(
        malformedClient.decide({
          input: 'x',
          questions: { q: { type: 'noul', instructions: 'ok?' } },
        }),
      ).rejects.toThrow(/parse/i);

      const invalidShapeClient = new GeminiDecisionClient(
        { apiKey: 'k' },
        vi.fn<DecisionFetchFn>(
          async () =>
            new Response(
              JSON.stringify({ answers: { q: { type: 'noul', noul: 'bad' } } }),
              { status: 200 },
            ),
        ),
      );
      await expect(
        invalidShapeClient.decide({
          input: 'x',
          questions: { q: { type: 'noul', instructions: 'ok?' } },
        }),
      ).rejects.toThrow(/Invalid Gemini Decision API answer/i);

      const oversizedClient = new GeminiDecisionClient(
        { apiKey: 'k' },
        vi.fn<DecisionFetchFn>(
          async () =>
            new Response('a'.repeat(2 * 1024 * 1024 + 64), { status: 200 }),
        ),
      );
      await expect(
        oversizedClient.decide({
          input: 'x',
          questions: { q: { type: 'noul', instructions: 'ok?' } },
        }),
      ).rejects.toThrow(/max size limit/i);
    });
  });

  describe('DecisionService', () => {
    it('reports availability, feature flags, and redacted public config', () => {
      const service = new DecisionService(makeEnabledConfig());
      expect(service.isAvailable()).toBe(true);
      expect(service.isFeatureEnabled('subagentIntent')).toBe(true);
      expect(service.isFeatureEnabled('memoryRerank')).toBe(true);

      const pub = service.getPublicConfig({
        hasOwnApiKey: true,
        hasSharedGeminiKey: false,
      });
      expect(pub).toEqual({
        enabled: true,
        provider: 'gemini',
        baseURL: 'https://generativelanguage.googleapis.com',
        model: 'gemini-decision-2',
        authMode: 'x-goog-api-key',
        useSharedProviderKey: true,
        useSharedGeminiKey: true,
        sharedKeyProvider: 'gemini',
        hasOwnApiKey: true,
        hasSharedProviderKey: false,
        hasSharedGeminiKey: false,
        requiresApiKey: true,
        effectiveAvailable: true,
        blockedByLocalOnly: false,
        timeoutMs: 2500,
        minConfidence: 0.75,
        features: {
          subagentIntent: true,
          memoryRerank: true,
        },
      });
      expect('apiKey' in pub).toBe(false);

      service.updateConfig(makeEnabledConfig(), true);
      expect(service.isAvailable()).toBe(false);
      expect(service.isFeatureEnabled('subagentIntent')).toBe(false);
    });

    it('classifySubagentIntent returns decision above minConfidence and null below threshold or on error', async () => {
      const decideMock = vi.fn();
      const service = new DecisionService(
        makeEnabledConfig({ minConfidence: 0.75 }),
        () => ({ decide: decideMock }),
      );

      decideMock.mockResolvedValueOnce({
        answers: {
          intent: {
            type: 'choice',
            choice: 'investigation',
            probabilities: { investigation: 0.92, general: 0.08 },
            confidence: 0.92,
          },
        },
        latencyMs: 42,
      });

      const res1 = await service.classifySubagentIntent(
        'Trace how auth middleware validates JWTs',
        'Researcher',
      );
      expect(res1).toEqual({
        intent: 'investigation',
        confidence: 0.92,
        latencyMs: 42,
      });

      // Low confidence -> null
      decideMock.mockResolvedValueOnce({
        answers: {
          intent: {
            type: 'choice',
            choice: 'surgical_edit',
            probabilities: { surgical_edit: 0.6 },
            confidence: 0.6,
          },
        },
        latencyMs: 20,
      });
      expect(
        await service.classifySubagentIntent('Do something ambiguous'),
      ).toBeNull();

      // Client error -> null (never throws)
      decideMock.mockRejectedValueOnce(new Error('network down'));
      expect(
        await service.classifySubagentIntent('Inspect module'),
      ).toBeNull();

      // Empty prompt and role -> null without calling client
      expect(await service.classifySubagentIntent('   ', '  ')).toBeNull();
      expect(decideMock).toHaveBeenCalledTimes(3);
    });

    it('rerankMemories filters by minRelevance, sorts descending, respects topK, and preserves [] vs null', async () => {
      const decideMock = vi.fn();
      const service = new DecisionService(
        makeEnabledConfig(),
        () => ({ decide: decideMock }),
      );

      const candidates = [
        makeMemory('m0', { title: 'Unrelated Note', content: 'A'.repeat(500) }),
        makeMemory('m1', {
          title: 'JWT Secret Rotation',
          content: 'Use kid header for key rotation',
          tags: ['jwt', 'auth'],
          relatedFiles: ['src/auth.ts'],
        }),
        makeMemory('m2', { title: 'JWT Clock Skew', content: 'Allow 30s tolerance' }),
      ];

      decideMock.mockResolvedValueOnce({
        answers: {
          m_0: { type: 'noul', noul: 0.15, confidence: 0.85 },
          m_1: { type: 'noul', noul: 0.72, confidence: 0.72 },
          m_2: { type: 'noul', noul: 0.93, confidence: 0.93 },
        },
        latencyMs: 55,
      });

      const reranked = await service.rerankMemories('fix JWT verification', candidates, {
        topK: 2,
        minRelevance: 0.35,
      });

      expect(reranked?.map((m) => m.id)).toEqual(['m2', 'm1']);
      const sentReq = decideMock.mock.calls[0]?.[0] as { input: string };
      expect(sentReq.input).not.toContain('A'.repeat(350));

      // All candidates below minRelevance -> returns [] (NOT null)
      decideMock.mockResolvedValueOnce({
        answers: {
          m_0: { type: 'noul', noul: 0.1, confidence: 0.9 },
          m_1: { type: 'noul', noul: 0.2, confidence: 0.8 },
        },
        latencyMs: 30,
      });
      const filteredEmpty = await service.rerankMemories(
        'unrelated query',
        candidates.slice(0, 2),
      );
      expect(filteredEmpty).toEqual([]);

      // Error -> returns null
      decideMock.mockRejectedValueOnce(new Error('timeout'));
      expect(
        await service.rerankMemories('jwt', candidates.slice(0, 2)),
      ).toBeNull();
    });

    it('testConnection works even when disabled and reports errors cleanly', async () => {
      const decideMock = vi.fn();
      const service = new DecisionService(
        createDefaultDecisionModelConfig(), // enabled: false
        () => ({ decide: decideMock }),
      );

      // Missing API key
      const missingKeyRes = await service.testConnection();
      expect(missingKeyRes.ok).toBe(false);
      expect(missingKeyRes.error).toMatch(/API key/i);

      decideMock.mockResolvedValueOnce({
        answers: { probe: { type: 'noul', noul: 0.99, confidence: 0.99 } },
        latencyMs: 33,
      });
      const okRes = await service.testConnection({
        apiKey: 'override-key',
        model: 'gemini-decision-2',
      });
      expect(okRes).toEqual({
        ok: true,
        model: 'gemini-decision-2',
        latencyMs: 33,
      });

      decideMock.mockRejectedValueOnce(new Error('HTTP 403 Forbidden'));
      const errRes = await service.testConnection({ apiKey: 'bad-key' });
      expect(errRes.ok).toBe(false);
      expect(errRes.error).toContain('HTTP 403 Forbidden');
    });
  });

  describe('AgentCoreEngine LocalOnlyMode integration', () => {
    it('blocks non-local decision model when localOnlyMode is enabled and unblocks when disabled', async () => {
      const wsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-decision-eng-'));
      try {
        const engine = new AgentCoreEngine({
          workspaceRoot: wsDir,
          localOnlyMode: true,
        });

        engine.setDecisionModelConfig(makeEnabledConfig(), {
          hasOwnApiKey: true,
          hasSharedGeminiKey: false,
        });

        const blockedPub = engine.getDecisionModelPublicConfig();
        expect(blockedPub.blockedByLocalOnly).toBe(true);
        expect(blockedPub.effectiveAvailable).toBe(false);
        expect(engine.getDecisionService().isAvailable()).toBe(false);

        const blockedTest = await engine.testDecisionConnection({
          apiKey: 'AIzaTestKey',
        });
        expect(blockedTest.ok).toBe(false);
        expect(blockedTest.latencyMs).toBe(0);
        expect(blockedTest.error).toMatch(/Local-Only Mode/i);

        engine.setLocalOnlyMode(false);
        const unblockedPub = engine.getDecisionModelPublicConfig();
        expect(unblockedPub.blockedByLocalOnly).toBe(false);
        expect(unblockedPub.effectiveAvailable).toBe(true);
        expect(engine.getDecisionService().isAvailable()).toBe(true);
      } finally {
        await fs.rm(wsDir, { recursive: true, force: true });
      }
    });

    it('allows local ollama decision provider while localOnlyMode is enabled even when stored provider is gemini', async () => {
      const wsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-decision-ollama-'));
      try {
        const fetchMock = vi.fn<DecisionFetchFn>(async () => {
          return new Response(
            JSON.stringify({
              answers: {
                probe: { noul: 0.99 },
              },
            }),
            { status: 200 },
          );
        });
        vi.stubGlobal('fetch', fetchMock);

        const engine = new AgentCoreEngine({
          workspaceRoot: wsDir,
          localOnlyMode: true,
        });

        engine.setDecisionModelConfig(makeEnabledConfig(), {
          hasOwnApiKey: true,
          hasSharedGeminiKey: false,
        });
        expect(engine.getDecisionModelPublicConfig().blockedByLocalOnly).toBe(true);

        const ollamaTest = await engine.testDecisionConnection({
          provider: 'ollama',
          baseURL: 'http://127.0.0.1:11434',
          model: 'd1',
        });
        expect(ollamaTest.ok).toBe(true);
        expect(ollamaTest.model).toBe('d1');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0]!;
        expect(url).toBe('http://127.0.0.1:11434/v1/systemone');
        const headers = init?.headers as Record<string, string>;
        expect(headers.Authorization).toBeUndefined();
        expect(headers['api-key']).toBeUndefined();
        expect(headers['x-goog-api-key']).toBeUndefined();

        engine.setDecisionModelConfig({
          ...createDefaultDecisionModelConfig('ollama'),
          enabled: true,
        });
        expect(engine.getDecisionModelPublicConfig().blockedByLocalOnly).toBe(false);
        expect(engine.getDecisionModelPublicConfig().effectiveAvailable).toBe(true);
        expect(engine.getDecisionModelPublicConfig().requiresApiKey).toBe(false);
      } finally {
        vi.unstubAllGlobals();
        await fs.rm(wsDir, { recursive: true, force: true });
      }
    });
  });

  describe('normalizeSystemOneUrl', () => {
    it('normalizes endpoints across all SystemOne native providers', () => {
      expect(normalizeSystemOneUrl('typesafe')).toBe(
        'https://api.typesafe.ai/v1/systemone',
      );
      expect(normalizeSystemOneUrl('typesafe', 'https://api.typesafe.ai/v1/')).toBe(
        'https://api.typesafe.ai/v1/systemone',
      );
      expect(normalizeSystemOneUrl('liquid')).toBe(
        'https://api.liquid.ai/decisions/v1/systemone',
      );
      expect(normalizeSystemOneUrl('liquid', 'https://api.liquid.ai/decisions/v1')).toBe(
        'https://api.liquid.ai/decisions/v1/systemone',
      );
      expect(() => normalizeSystemOneUrl('microsoft')).toThrow(/base URL is required/i);
      expect(
        normalizeSystemOneUrl('microsoft', 'https://my-res.services.ai.azure.com/'),
      ).toBe(
        'https://my-res.services.ai.azure.com/providers/microsoft/v1/systemone',
      );
      expect(
        normalizeSystemOneUrl(
          'microsoft',
          'https://my-res.services.ai.azure.com/providers/microsoft',
        ),
      ).toBe(
        'https://my-res.services.ai.azure.com/providers/microsoft/v1/systemone',
      );
      expect(
        normalizeSystemOneUrl(
          'microsoft',
          'https://my-res.services.ai.azure.com/providers/microsoft/v1',
        ),
      ).toBe(
        'https://my-res.services.ai.azure.com/providers/microsoft/v1/systemone',
      );
      expect(normalizeSystemOneUrl('levanto')).toBe(
        'https://sage.levanto.ai/v1/decisions',
      );
      expect(normalizeSystemOneUrl('levanto', 'https://sage.levanto.ai/v1')).toBe(
        'https://sage.levanto.ai/v1/decisions',
      );
      expect(normalizeSystemOneUrl('openrouter')).toBe(
        'https://openrouter.ai/api/v1/decisions',
      );
      expect(normalizeSystemOneUrl('openrouter', 'https://openrouter.ai')).toBe(
        'https://openrouter.ai/api/v1/decisions',
      );
      expect(normalizeSystemOneUrl('openrouter', 'https://openrouter.ai/api/v1/')).toBe(
        'https://openrouter.ai/api/v1/decisions',
      );
      expect(normalizeSystemOneUrl('ollama')).toBe(
        'http://127.0.0.1:11434/v1/systemone',
      );
      expect(normalizeSystemOneUrl('ollama', 'http://localhost:11434/v1/')).toBe(
        'http://localhost:11434/v1/systemone',
      );
      expect(normalizeSystemOneUrl('custom', 'http://127.0.0.1:8000')).toBe(
        'http://127.0.0.1:8000/v1/systemone',
      );
      expect(normalizeSystemOneUrl('custom', 'http://127.0.0.1:8000/v1/decisions')).toBe(
        'http://127.0.0.1:8000/v1/decisions',
      );
      expect(normalizeSystemOneUrl('custom', 'http://127.0.0.1:8000/v1beta/decisions')).toBe(
        'http://127.0.0.1:8000/v1beta/decisions',
      );
    });
  });

  describe('SystemOneDecisionClient & Redirect Security', () => {
    it('supports TypeSafe bearer auth, state payload, and inferred noul confidence', async () => {
      const fetchMock = vi.fn<DecisionFetchFn>(async () => {
        return new Response(
          JSON.stringify({
            answers: {
              rel: { noul: 0.2 },
            },
            usage: { input_tokens: 15, output_tokens: 0 },
          }),
          { status: 200 },
        );
      });

      const client = new SystemOneDecisionClient(
        {
          provider: 'typesafe',
          apiKey: 'ts-secret-key',
          model: 'jev-latest',
        },
        fetchMock,
      );

      const res = await client.decide({
        input: 'Check with key sk-ant-abcdefghijklmnop1234',
        questions: {
          rel: { type: 'noul', instructions: 'Is relevant?' },
        },
      });

      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe('https://api.typesafe.ai/v1/systemone');
      expect((init?.headers as Record<string, string>).Authorization).toBe(
        'Bearer ts-secret-key',
      );
      const body = JSON.parse(String(init?.body)) as {
        model: string;
        state: string;
        input?: string;
      };
      expect(body.model).toBe('jev-latest');
      expect(body.input).toBeUndefined();
      expect(body.state).toContain('[REDACTED:anthropic-key]');

      expect(res.answers.rel).toEqual({
        type: 'noul',
        noul: 0.2,
        confidence: 0.8,
      });
      expect(res.usage).toEqual({
        totalInputTokens: 15,
        totalOutputTokens: 0,
        totalTokens: 15,
      });
    });

    it('supports Liquid probability variant, Microsoft Foundry api-key + Entra bearer, and rubric -> criteria mapping', async () => {
      const liquidFetch = vi.fn<DecisionFetchFn>(async () => {
        return new Response(
          JSON.stringify({
            answers: {
              q: { probability: 0.77 },
            },
            usage: { prompt_tokens: 20, completion_tokens: 0, total_tokens: 20 },
          }),
          { status: 200 },
        );
      });
      const liquidClient = new SystemOneDecisionClient(
        { provider: 'liquid', apiKey: 'lq-key' },
        liquidFetch,
      );
      const liquidRes = await liquidClient.decide({
        input: 'liquid test',
        questions: { q: { type: 'noul', instructions: 'ok?' } },
      });
      expect(liquidRes.answers.q).toEqual({
        type: 'noul',
        noul: 0.77,
        confidence: 0.77,
      });
      expect(liquidRes.usage?.totalInputTokens).toBe(20);

      const msFetch = vi
        .fn<DecisionFetchFn>()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              answers: {
                quality: { score: 2, level: 'good', probabilities: [0.1, 0.2, 0.7] },
              },
            }),
            { status: 200 },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              answers: {
                q: { noul: 0.9 },
              },
            }),
            { status: 200 },
          ),
        );
      const msClient = new SystemOneDecisionClient(
        {
          provider: 'microsoft',
          baseURL: 'https://foundry.services.ai.azure.com',
          apiKey: 'azure-api-key',
          authMode: 'api-key',
        },
        msFetch,
      );
      const msRes = await msClient.decide({
        input: 'rate this patch',
        questions: {
          quality: {
            type: 'score',
            instructions: 'Rate patch quality',
            rubric: ['poor', 'fair', 'good'],
          },
        },
      });
      const [msUrl, msInit] = msFetch.mock.calls[0]!;
      expect(msUrl).toBe(
        'https://foundry.services.ai.azure.com/providers/microsoft/v1/systemone',
      );
      const msHeaders = msInit?.headers as Record<string, string>;
      expect(msHeaders['api-key']).toBe('azure-api-key');
      expect(msHeaders.Authorization).toBeUndefined();
      const msBody = JSON.parse(String(msInit?.body)) as {
        questions: { quality: { criteria?: string[]; rubric?: string[] } };
      };
      expect(msBody.questions.quality.criteria).toEqual(['poor', 'fair', 'good']);
      expect(msBody.questions.quality.rubric).toBeUndefined();
      expect(msRes.answers.quality).toEqual({
        type: 'score',
        score: 2,
        level: 'good',
        probabilities: [0.1, 0.2, 0.7],
        confidence: 0.7,
      });

      // Entra ID Bearer mode
      const entraClient = new SystemOneDecisionClient(
        {
          provider: 'microsoft',
          baseURL: 'https://foundry.services.ai.azure.com',
          apiKey: 'entra-jwt-token',
          authMode: 'bearer',
        },
        msFetch,
      );
      await entraClient.decide({
        input: 'rate',
        questions: { q: { type: 'noul', instructions: 'ok?' } },
      });
      const entraHeaders = msFetch.mock.calls[1]?.[1]?.headers as Record<string, string>;
      expect(entraHeaders.Authorization).toBe('Bearer entra-jwt-token');
      expect(entraHeaders['api-key']).toBeUndefined();
    });

    it('supports Levanto array answers, OpenRouter gateway, and Ollama keyless/optional bearer', async () => {
      const levantoFetch = vi.fn<DecisionFetchFn>(async () => {
        return new Response(
          JSON.stringify({
            answers: [
              { id: 'c1', value: 'review_testing', selected_probability: 0.84 },
              { key: 's1', value: 3, level: 'strong', confidence: 0.9 },
            ],
          }),
          { status: 200 },
        );
      });
      const levantoClient = new SystemOneDecisionClient(
        { provider: 'levanto', apiKey: 'lv-key' },
        levantoFetch,
      );
      const levantoRes = await levantoClient.decide({
        input: 'run vitest',
        questions: {
          c1: {
            type: 'choice',
            instructions: 'intent',
            criteria: { review_testing: 'tests', general: 'other' },
          },
          s1: {
            type: 'score',
            instructions: 'strength',
            rubric: ['weak', 'ok', 'strong'],
          },
        },
      });
      expect(levantoFetch.mock.calls[0]?.[0]).toBe(
        'https://sage.levanto.ai/v1/decisions',
      );
      expect(levantoRes.answers.c1).toEqual({
        type: 'choice',
        choice: 'review_testing',
        probabilities: { review_testing: 0.84 },
        confidence: 0.84,
      });
      expect(levantoRes.answers.s1).toEqual({
        type: 'score',
        score: 3,
        level: 'strong',
        confidence: 0.9,
      });

      const orFetch = vi.fn<DecisionFetchFn>(async () => {
        return new Response(
          JSON.stringify({
            answers: { q: { probabilities: { yes: 0.88, no: 0.12 } } },
          }),
          { status: 200 },
        );
      });
      const orClient = new SystemOneDecisionClient(
        { provider: 'openrouter', apiKey: 'or-key' },
        orFetch,
      );
      const orRes = await orClient.decide({
        input: 'hello',
        questions: { q: { type: 'noul', instructions: 'yes?' } },
      });
      expect(orFetch.mock.calls[0]?.[0]).toBe(
        'https://openrouter.ai/api/v1/decisions',
      );
      expect(orRes.answers.q).toEqual({
        type: 'noul',
        noul: 0.88,
        confidence: 0.88,
      });

      // Ollama keyless vs optional bearer token
      const ollamaFetch = vi.fn<DecisionFetchFn>(async () => {
        return new Response(
          JSON.stringify({ answers: { q: { noul: 0.9 } } }),
          { status: 200 },
        );
      });
      const ollamaKeyless = new SystemOneDecisionClient(
        { provider: 'ollama' },
        ollamaFetch,
      );
      await ollamaKeyless.decide({
        input: 'local',
        questions: { q: { type: 'noul', instructions: 'ok?' } },
      });
      expect((ollamaFetch.mock.calls[0]?.[1]?.headers as Record<string, string>).Authorization).toBeUndefined();

      const ollamaWithToken = new SystemOneDecisionClient(
        { provider: 'ollama', apiKey: 'ollama-token' },
        ollamaFetch,
      );
      await ollamaWithToken.decide({
        input: 'local',
        questions: { q: { type: 'noul', instructions: 'ok?' } },
      });
      expect((ollamaFetch.mock.calls[1]?.[1]?.headers as Record<string, string>).Authorization).toBe(
        'Bearer ollama-token',
      );
    });

    it('strips api-key header on cross-origin GET redirect and blocks cross-origin POST redirects', async () => {
      const seenHeaders: Array<Record<string, string>> = [];
      const redirectGetFetch = vi.fn<DecisionFetchFn>(async (url, init) => {
        seenHeaders.push({ ...(init?.headers as Record<string, string>) });
        if (new URL(String(url)).origin === 'https://source.example') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://target.example/done' },
          });
        }
        return new Response('ok', { status: 200 });
      });

      const res = await fetchWithSafeRedirects(
        'https://source.example/start',
        {
          method: 'GET',
          headers: { 'api-key': 'secret-azure-key', 'x-custom': 'keep' },
        },
        {
          fetchFn: redirectGetFetch,
          validateUrl: () => {},
        },
      );
      expect(res.status).toBe(200);
      expect(seenHeaders[0]?.['api-key']).toBe('secret-azure-key');
      expect(seenHeaders[1]?.['api-key']).toBeUndefined();
      expect(seenHeaders[1]?.['x-custom']).toBe('keep');

      const redirectPostFetch = vi.fn<DecisionFetchFn>(async () => {
        return new Response(null, {
          status: 307,
          headers: { location: 'https://evil.example/steal' },
        });
      });
      await expect(
        fetchWithSafeRedirects(
          'https://source.example/post',
          {
            method: 'POST',
            headers: { 'api-key': 'secret-azure-key' },
            body: '{}',
          },
          {
            fetchFn: redirectPostFetch,
            validateUrl: () => {},
          },
        ),
      ).rejects.toThrow(/cross-origin redirect/i);
    });

    it('never leaks stored provider apiKey when testing a different provider in DecisionService', async () => {
      const capturedConfigs: Array<{ provider: string; apiKey?: string }> = [];
      const service = new DecisionService(
        makeEnabledConfig({ provider: 'gemini', apiKey: 'gemini-only-key' }),
        (cfg) => {
          capturedConfigs.push({ provider: cfg.provider, apiKey: cfg.apiKey });
          return {
            decide: async () => ({
              answers: { probe: { type: 'noul', noul: 0.9, confidence: 0.9 } },
              latencyMs: 5,
            }),
          };
        },
      );

      const missingKeyRes = await service.testConnection({ provider: 'typesafe' });
      expect(missingKeyRes.ok).toBe(false);
      expect(capturedConfigs).toHaveLength(0);

      const ollamaRes = await service.testConnection({ provider: 'ollama' });
      expect(ollamaRes.ok).toBe(true);
      expect(capturedConfigs).toEqual([{ provider: 'ollama', apiKey: undefined }]);
    });
  });

  describe('Execution Statistics & Error Classification', () => {
    it('classifies decision errors accurately across categories', () => {
      const localErr = new Error('Blocked by Local-Only Mode');
      localErr.name = 'LocalOnlyModeError';
      expect(classifyDecisionError(localErr)).toBe('local_only_blocked');

      expect(classifyDecisionError(new Error('Gemini Decision request timed out after 2500ms'))).toBe('timeout');

      const abortController = new AbortController();
      abortController.abort();
      expect(classifyDecisionError(new Error('stopped'), abortController.signal)).toBe('aborted');
      expect(classifyDecisionError(new DOMException('Aborted', 'AbortError'))).toBe('aborted');

      expect(classifyDecisionError(new Error('API error (HTTP 401): Unauthorized'))).toBe('http_401');
      expect(classifyDecisionError(new Error('API error (HTTP 403): Forbidden'))).toBe('http_403');
      expect(classifyDecisionError(new Error('API error (HTTP 429): Rate limit'))).toBe('http_429');
      expect(classifyDecisionError(new Error('API error (HTTP 400): Bad request'))).toBe('http_4xx');
      expect(classifyDecisionError(new Error('API error (HTTP 503): Unavailable'))).toBe('http_5xx');

      expect(classifyDecisionError(new Error("Unsafe Decision API endpoint host '169.254.169.254'."))).toBe('unsafe_endpoint');
      expect(classifyDecisionError(new Error('Blocked cross-origin redirect'))).toBe('unsafe_endpoint');
      expect(classifyDecisionError(new Error('Failed to parse Gemini Decision API JSON response'))).toBe('invalid_response');
      expect(classifyDecisionError(new Error('Decision model returned an unexpected probe answer.'))).toBe('invalid_response');
      expect(classifyDecisionError(new Error('Decision model API key is missing.'))).toBe('config_error');
      expect(classifyDecisionError(new TypeError('fetch failed'))).toBe('network');
      expect(classifyDecisionError(new Error('ECONNREFUSED 127.0.0.1:11434'))).toBe('network');
      expect(classifyDecisionError(new Error('something completely unexpected'))).toBe('unknown');
    });

    it('sanitizes secrets and truncates long error summaries', () => {
      const secretMsg =
        'Failed with sk-ant-abcdefghijklmnop1234 and postgres://admin:supersecretpass@db.internal:5432/app ' +
        'x'.repeat(400);
      const summary = sanitizeDecisionErrorSummary(new Error(secretMsg));
      expect(summary).not.toContain('sk-ant-abcdefghijklmnop1234');
      expect(summary).not.toContain('supersecretpass');
      expect(summary).toContain('[REDACTED:anthropic-key]');
      expect(summary).toContain('[REDACTED:db-url]');
      expect(summary.endsWith('...')).toBe(true);
      expect(summary.length).toBeLessThanOrEqual(303);
    });

    it('tracks success, fallback, failure, excludes connectionTest from totals, enforces 50-event cap, and resets cleanly', async () => {
      const decideMock = vi.fn();
      const service = new DecisionService(
        makeEnabledConfig({ minConfidence: 0.75 }),
        () => ({ decide: decideMock }),
      );

      // Guarded calls must NOT record stats
      await service.classifySubagentIntent('   ', '  ');
      await service.rerankMemories('query', [makeMemory('only-one')]);
      expect(service.getStats().totals.totalCalls).toBe(0);

      // 1. subagentIntent success
      decideMock.mockResolvedValueOnce({
        answers: {
          intent: {
            type: 'choice',
            choice: 'investigation',
            probabilities: { investigation: 0.91 },
            confidence: 0.91,
          },
        },
        latencyMs: 40,
      });
      await service.classifySubagentIntent('Trace login flow', 'Researcher');

      // 2. subagentIntent low-confidence fallback
      decideMock.mockResolvedValueOnce({
        answers: {
          intent: {
            type: 'choice',
            choice: 'general',
            probabilities: { general: 0.6 },
            confidence: 0.6,
          },
        },
        latencyMs: 20,
      });
      await service.classifySubagentIntent('Unclear request');

      // 3. subagentIntent invalid choice answer -> failure / invalid_response
      decideMock.mockResolvedValueOnce({
        answers: {
          intent: { type: 'noul', noul: 0.5, confidence: 0.5 },
        },
        latencyMs: 10,
      });
      await service.classifySubagentIntent('Bad response');

      // 4. subagentIntent thrown error -> failure with redacted summary
      decideMock.mockRejectedValueOnce(new Error('HTTP 429 sk-ant-abcdefghijklmnop1234'));
      await service.classifySubagentIntent('Rate limited call');

      // 5. rerankMemories success (including filtered empty array [])
      decideMock.mockResolvedValueOnce({
        answers: {
          m_0: { type: 'noul', noul: 0.1, confidence: 0.9 },
          m_1: { type: 'noul', noul: 0.2, confidence: 0.8 },
        },
        latencyMs: 50,
      });
      const rerankedEmpty = await service.rerankMemories('query', [
        makeMemory('a'),
        makeMemory('b'),
      ]);
      expect(rerankedEmpty).toEqual([]);

      // 6. rerankMemories zero valid answers -> failure
      decideMock.mockResolvedValueOnce({
        answers: {
          m_0: { type: 'choice', choice: 'bad', probabilities: {}, confidence: 1 },
        },
        latencyMs: 15,
      });
      expect(await service.rerankMemories('query', [makeMemory('a'), makeMemory('b')])).toBeNull();

      // 7. rerankMemories timeout -> failure / timeout
      decideMock.mockRejectedValueOnce(new Error('Gemini Decision request timed out after 2500ms'));
      expect(await service.rerankMemories('query', [makeMemory('a'), makeMemory('b')])).toBeNull();

      // 8. connectionTest success -> must NOT pollute totals
      decideMock.mockResolvedValueOnce({
        answers: { probe: { type: 'noul', noul: 0.99, confidence: 0.99 } },
        latencyMs: 25,
      });
      expect((await service.testConnection()).ok).toBe(true);

      const snapshot = service.getStats();
      expect(snapshot.byFeature.subagentIntent.successCount).toBe(1);
      expect(snapshot.byFeature.subagentIntent.fallbackCount).toBe(1);
      expect(snapshot.byFeature.subagentIntent.failureCount).toBe(2);
      expect(snapshot.byFeature.memoryRerank.successCount).toBe(1);
      expect(snapshot.byFeature.memoryRerank.failureCount).toBe(2);
      expect(snapshot.byFeature.connectionTest.successCount).toBe(1);
      expect(snapshot.byFeature.connectionTest.totalCalls).toBe(1);

      // Runtime totals exclude connectionTest
      expect(snapshot.totals.totalCalls).toBe(7);
      expect(snapshot.totals.successCount).toBe(2);
      expect(snapshot.totals.fallbackCount).toBe(1);
      expect(snapshot.totals.failureCount).toBe(4);
      expect(snapshot.totals.lastErrorType).toBe('timeout');
      expect(snapshot.totals.lastErrorMessage).toContain('timed out');
      expect(
        snapshot.recentEvents.some((e) => e.errorMessage?.includes('sk-ant-abcdefghijklmnop1234')),
      ).toBe(false);
      expect(
        snapshot.recentEvents.some((e) => e.errorMessage?.includes('[REDACTED:anthropic-key]')),
      ).toBe(true);

      // Ring buffer cap: 60 more runtime calls -> totalCalls grows, recentEvents capped at 50
      service.resetStats();
      expect(service.getStats().totals.totalCalls).toBe(0);
      expect(service.getStats().recentEvents).toHaveLength(0);

      for (let i = 0; i < 60; i++) {
        service.recordCallEvent({
          feature: 'subagentIntent',
          provider: 'gemini',
          model: 'gemini-decision-2',
          outcome: 'success',
          latencyMs: 10,
          detail: `call-${i}`,
          timestamp: 1000 + i,
        });
      }
      const capped = service.getStats();
      expect(capped.totals.totalCalls).toBe(60);
      expect(capped.recentEvents).toHaveLength(50);
      expect(capped.recentEvents[0]?.detail).toBe('call-59');
      expect(capped.recentEvents[49]?.detail).toBe('call-10');
    });

    it('delegates to stats persistence adapter and swallows adapter errors safely', async () => {
      const adapter: DecisionStatsPersistenceAdapter = {
        recordDecisionCall: vi.fn(() => {
          throw new Error('disk full');
        }),
        getDecisionStats: vi.fn(() => {
          throw new Error('db locked');
        }),
        resetDecisionStats: vi.fn(() => {
          throw new Error('read only');
        }),
      };
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const service = new DecisionService(makeEnabledConfig(), () => ({
        decide: async () => ({
          answers: {
            intent: {
              type: 'choice',
              choice: 'implementation',
              probabilities: { implementation: 0.9 },
              confidence: 0.9,
            },
          },
          latencyMs: 30,
        }),
      }));
      service.setStatsPersistenceAdapter(adapter);

      const res = await service.classifySubagentIntent('Implement feature X');
      expect(res?.intent).toBe('implementation');
      expect(adapter.recordDecisionCall).toHaveBeenCalledTimes(1);

      // Falls back to in-memory snapshot when adapter throws
      const stats = service.getStats();
      expect(stats.totals.successCount).toBe(1);
      expect(adapter.getDecisionStats).toHaveBeenCalledTimes(1);

      service.resetStats();
      expect(adapter.resetDecisionStats).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalled();
    });

    it('records local_only_blocked failure on AgentCoreEngine.testDecisionConnection under Local-Only Mode', async () => {
      const wsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-decision-stats-lo-'));
      try {
        const engine = new AgentCoreEngine({
          workspaceRoot: wsDir,
          localOnlyMode: true,
        });
        engine.setDecisionModelConfig(makeEnabledConfig(), {
          hasOwnApiKey: true,
          hasSharedGeminiKey: false,
        });

        const res = await engine.testDecisionConnection({ apiKey: 'AIzaTestKey' });
        expect(res.ok).toBe(false);

        const stats = engine.getDecisionStats();
        expect(stats.totals.totalCalls).toBe(0);
        expect(stats.byFeature.connectionTest.failureCount).toBe(1);
        expect(stats.byFeature.connectionTest.lastErrorType).toBe('local_only_blocked');
        expect(stats.recentEvents[0]).toMatchObject({
          feature: 'connectionTest',
          outcome: 'failure',
          errorType: 'local_only_blocked',
        });
      } finally {
        await fs.rm(wsDir, { recursive: true, force: true });
      }
    });

    it('accumulates token counts, estimatedCostUsd, sessionId, and taskId while excluding connectionTest from totals', async () => {
      const decideMock = vi.fn();
      const service = new DecisionService(
        makeEnabledConfig({ provider: 'gemini', model: 'gemini-decision-2' }),
        () => ({ decide: decideMock }),
      );

      decideMock.mockResolvedValueOnce({
        answers: {
          intent: {
            type: 'choice',
            choice: 'investigation',
            probabilities: { investigation: 0.9 },
            confidence: 0.9,
          },
        },
        usage: {
          totalInputTokens: 1000,
          totalOutputTokens: 100,
          totalTokens: 1100,
        },
        latencyMs: 30,
      });
      await service.classifySubagentIntent('Explore files', 'Researcher', undefined, {
        sessionId: 'sess_tok_1',
        taskId: 'task_tok_1',
      });

      decideMock.mockResolvedValueOnce({
        answers: {
          m_0: { type: 'noul', noul: 0.8, confidence: 0.8 },
          m_1: { type: 'noul', noul: 0.2, confidence: 0.8 },
        },
        usage: {
          totalInputTokens: 500,
          totalOutputTokens: 50,
          totalTokens: 550,
          costUsd: 0.0005,
        },
        latencyMs: 40,
      });
      await service.rerankMemories('auth', [makeMemory('m0'), makeMemory('m1')], {
        sessionId: 'sess_tok_1',
        taskId: 'task_tok_1',
      });

      decideMock.mockResolvedValueOnce({
        answers: {
          probe: { type: 'noul', noul: 0.99, confidence: 0.99 },
        },
        usage: {
          totalInputTokens: 200,
          totalOutputTokens: 10,
          totalTokens: 210,
        },
        latencyMs: 12,
      });
      await service.testConnection();

      const snap = service.getStats();
      expect(snap.totals.totalInputTokens).toBe(1500);
      expect(snap.totals.totalOutputTokens).toBe(150);
      expect(snap.totals.totalTokens).toBe(1650);
      expect(snap.totals.usageReportedCalls).toBe(2);
      // 1000 * 0.1/1M + 100 * 0.4/1M = 0.00014 + reported 0.0005 = 0.00064
      expect(snap.totals.estimatedCostUsd).toBeCloseTo(0.00064, 7);
      expect(snap.byFeature.connectionTest.totalTokens).toBe(210);
      expect(snap.recentEvents[1]).toMatchObject({
        feature: 'memoryRerank',
        sessionId: 'sess_tok_1',
        taskId: 'task_tok_1',
        inputTokens: 500,
        outputTokens: 50,
        totalTokens: 550,
        estimatedCostUsd: 0.0005,
        usageReported: true,
      });
    });
  });
});
