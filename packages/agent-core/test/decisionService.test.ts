import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DecisionModelConfig, MemoryItem } from '@harni/types';
import {
  AgentCoreEngine,
  DecisionService,
  GeminiDecisionClient,
  createDefaultDecisionModelConfig,
  normalizeGeminiDecisionsUrl,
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
        useSharedGeminiKey: true,
        hasOwnApiKey: true,
        hasSharedGeminiKey: false,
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
  });
});
