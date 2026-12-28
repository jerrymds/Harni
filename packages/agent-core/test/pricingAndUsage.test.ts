import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  estimateTokenCostUsd,
  formatCostUsd,
  resolveModelTokenPricing,
  type DecisionCallEventInput,
} from '@harni/types';
import {
  AgentCoreEngine,
  MockProvider,
  OpenAIProvider,
  type StreamChunk,
} from '../src/index.js';

function createOpenAISseResponse(events: unknown[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const evt of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(evt)}\n\n`));
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('Pricing Catalog & Dual-Layer Token/Cost Tracking', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('resolveModelTokenPricing & estimateTokenCostUsd & formatCostUsd', () => {
    it('returns local_free $0 pricing for Ollama, LM Studio, vLLM, and localhost custom endpoints', () => {
      for (const provider of ['ollama', 'lmstudio', 'vllm']) {
        const res = estimateTokenCostUsd({
          provider,
          model: 'llama3.3',
          inputTokens: 100_000,
          outputTokens: 50_000,
        });
        expect(res).toMatchObject({
          costUsd: 0,
          source: 'local_free',
          priced: true,
        });
      }

      const localCustom = estimateTokenCostUsd({
        provider: 'custom',
        model: 'my-local-model',
        baseURL: 'http://127.0.0.1:8080/v1',
        inputTokens: 50_000,
        outputTokens: 10_000,
      });
      expect(localCustom.source).toBe('local_free');
      expect(localCustom.costUsd).toBe(0);
    });

    it('prices decision and production models from catalog including org/ prefix and thinking suffix stripping', () => {
      const decRes = estimateTokenCostUsd({
        provider: 'gemini',
        model: 'gemini-decision-2',
        inputTokens: 1_000_000,
        outputTokens: 500_000,
        layer: 'decision',
      });
      expect(decRes.source).toBe('catalog');
      expect(decRes.priced).toBe(true);
      expect(decRes.costUsd).toBeCloseTo(0.3, 6);

      const sageRes = estimateTokenCostUsd({
        provider: 'openrouter',
        model: 'levanto/sage2',
        inputTokens: 1_000_000,
        outputTokens: 0,
        layer: 'decision',
      });
      expect(sageRes.source).toBe('catalog');
      expect(sageRes.costUsd).toBeCloseTo(0.12, 6);

      const claudeRes = estimateTokenCostUsd({
        provider: 'anthropic',
        model: 'claude-sonnet-4-5-20250929',
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        layer: 'production',
      });
      expect(claudeRes.costUsd).toBeCloseTo(18, 6);

      const flashAcp = resolveModelTokenPricing('antigravity', 'gemini-3.8-flash-high:acp', {
        layer: 'production',
      });
      expect(flashAcp.source).toBe('catalog');
      expect(flashAcp.pricing?.inputPerMillion).toBe(0.15);
    });

    it('applies cache token discount when cacheRead/cacheWrite <= inputTokens', () => {
      const res = estimateTokenCostUsd({
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        inputTokens: 1_000_000,
        outputTokens: 0,
        cacheReadTokens: 800_000,
        cacheWriteTokens: 100_000,
        layer: 'production',
      });
      // uncached: 100k * 3 = 0.30, cacheRead: 800k * 0.3 = 0.24, cacheWrite: 100k * 3.75 = 0.375
      expect(res.costUsd).toBeCloseTo(0.915, 6);
    });

    it('prefers provider-reported costUsd and marks unknown models priced: false', () => {
      const reported = estimateTokenCostUsd({
        provider: 'openrouter',
        model: 'unknown/proprietary-model',
        inputTokens: 1000,
        outputTokens: 1000,
        reportedCostUsd: 0.012345678,
      });
      expect(reported).toEqual({
        costUsd: 0.01234568,
        source: 'provider_reported',
        priced: true,
      });

      const unknown = estimateTokenCostUsd({
        provider: 'custom',
        model: 'completely-unknown-xyz',
        baseURL: 'https://api.example.com/v1',
        inputTokens: 10_000,
        outputTokens: 2_000,
      });
      expect(unknown).toEqual({
        costUsd: 0,
        source: 'unknown',
        priced: false,
      });
    });

    it('formats USD costs accurately across thresholds', () => {
      expect(formatCostUsd(Number.NaN)).toBe('—');
      expect(formatCostUsd(0, { priced: false })).toBe('—');
      expect(formatCostUsd(0)).toBe('$0.00');
      expect(formatCostUsd(0.00005)).toBe('<$0.0001');
      expect(formatCostUsd(0.0042)).toBe('$0.0042');
      expect(formatCostUsd(1.256)).toBe('$1.26');
    });
  });

  describe('OpenAIProvider streaming usage', () => {
    it('sends stream_options.include_usage and parses final usage chunk with empty choices', async () => {
      let capturedBody: Record<string, unknown> | undefined;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return createOpenAISseResponse([
          { choices: [{ delta: { content: 'Hello ' } }] },
          { choices: [{ delta: { content: 'world' } }] },
          {
            choices: [],
            usage: {
              prompt_tokens: 120,
              completion_tokens: 30,
              total_tokens: 150,
              prompt_tokens_details: { cached_tokens: 40 },
            },
          },
        ]);
      });

      const provider = new OpenAIProvider('openai', {
        apiKey: 'sk-test-123',
        model: 'gpt-4o-mini',
      });
      const chunks: StreamChunk[] = [];
      const result = await provider.streamCompletion(
        [{ id: '1', role: 'user', content: 'hi', timestamp: 1 }],
        'sys',
        [],
        (c) => chunks.push(c),
      );

      expect(capturedBody?.stream_options).toEqual({ include_usage: true });
      expect(result.text).toBe('Hello world');
      expect(result.usage).toEqual({
        promptTokens: 120,
        completionTokens: 30,
        totalTokens: 150,
        cacheReadTokens: 40,
      });
      expect(chunks).toContainEqual({
        type: 'usage',
        usage: {
          promptTokens: 120,
          completionTokens: 30,
          totalTokens: 150,
          cacheReadTokens: 40,
        },
      });
    });
  });

  describe('AgentCoreEngine dual-layer usage accounting', () => {
    it('splits production (main + subagents) vs decision tokens & costs and resets decision stats cleanly', async () => {
      const wsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-dual-usage-'));
      const engine = new AgentCoreEngine({
        workspaceRoot: wsDir,
        defaultProvider: 'anthropic',
        defaultModel: 'claude-sonnet-4-5',
        autoTestEnabled: false,
        gitCheckpointEnabled: false,
        experienceLearningEnabled: false,
      });

      try {
        const sessionId = 'sess_dual_1';
        const mockMain = new MockProvider({
          script: [
            {
              text: 'Main turn done',
              usage: { promptTokens: 1000, completionTokens: 200, totalTokens: 1200 },
              usageChunk: { promptTokens: 1000, completionTokens: 200, totalTokens: 1200 },
            },
          ],
        });

        await engine.startTask('Implement dual-layer cost meter', {
          sessionId,
          provider: 'anthropic',
          model: 'claude-sonnet-4-5',
          customProvider: mockMain,
        });

        // Simulate subagent completion with token usage
        const subEvent: {
          sessionId: string;
          subagentId: string;
          status: 'completed';
          result: string;
          durationMs: number;
          tokenUsage: { promptTokens: number; completionTokens: number; totalTokens: number };
        } = {
          sessionId,
          subagentId: 'sub_test_1',
          status: 'completed',
          result: 'Subagent finished',
          durationMs: 100,
          tokenUsage: { promptTokens: 500, completionTokens: 100, totalTokens: 600 },
        };
        engine.getSubagentManager().emit('subagent:completed', subEvent);

        // Simulate decision layer events (1 intent + 1 rerank)
        const intentEvent: DecisionCallEventInput = {
          feature: 'subagentIntent',
          provider: 'gemini',
          model: 'gemini-decision-2',
          outcome: 'success',
          latencyMs: 35,
          sessionId,
          inputTokens: 200,
          outputTokens: 10,
          totalTokens: 210,
          usageReported: true,
        };
        const rerankEvent: DecisionCallEventInput = {
          feature: 'memoryRerank',
          provider: 'gemini',
          model: 'gemini-decision-2',
          outcome: 'success',
          latencyMs: 42,
          sessionId,
          inputTokens: 300,
          outputTokens: 20,
          totalTokens: 320,
          usageReported: true,
        };
        engine.getDecisionService().recordCallEvent(intentEvent);
        engine.getDecisionService().recordCallEvent(rerankEvent);

        const taskState = engine.getTaskState(sessionId);
        const bd = taskState?.usageBreakdown;
        expect(bd).toBeDefined();
        expect(bd?.production.main.totalTokens).toBe(1200);
        expect(bd?.production.main.estimatedTokens).toBe(false);
        expect(bd?.production.subagents.totalTokens).toBe(600);
        expect(bd?.production.totalTokens).toBe(1800);
        expect(bd?.production.turns).toBe(1);
        expect(bd?.decision.totalCalls).toBe(2);
        expect(bd?.decision.inputTokens).toBe(500);
        expect(bd?.decision.outputTokens).toBe(30);
        expect(bd?.decision.totalTokens).toBe(530);
        expect(bd?.decision.byFeature.subagentIntent.calls).toBe(1);
        expect(bd?.decision.byFeature.memoryRerank.calls).toBe(1);
        expect(bd?.combinedTokens).toBe(2330);
        expect(bd?.decisionTokenShare).toBeCloseTo(530 / 2330, 3);
        expect(bd?.production.estimatedCostUsd).toBeGreaterThan(0);
        expect(bd?.decision.estimatedCostUsd).toBeGreaterThan(0);

        const summary = engine.getUsageLayerSummary();
        expect(summary.production.totalTokens).toBe(1800);
        expect(summary.decision.totalTokens).toBe(530);
        expect(summary.combinedTokens).toBe(2330);
        expect(summary.bySession).toHaveLength(1);

        // Reset decision stats -> zeroes decision counters WITHOUT altering production counters
        engine.resetDecisionStats();
        const afterReset = engine.getTaskState(sessionId)?.usageBreakdown;
        expect(afterReset?.decision.totalCalls).toBe(0);
        expect(afterReset?.decision.totalTokens).toBe(0);
        expect(afterReset?.production.totalTokens).toBe(1800);
        expect(afterReset?.production.main.totalTokens).toBe(1200);
        expect(afterReset?.production.subagents.totalTokens).toBe(600);
      } finally {
        await engine.dispose();
        await fs.rm(wsDir, { recursive: true, force: true });
      }
    });
  });
});
