import type { ChatMessage, MemoryLearningMode } from '@harni/types';
import { redactSecrets } from '../utils/secretGuard.js';
import type { MemoryService } from './memoryService.js';
import {
  MemoryReflector,
  normalizeReflectionCandidates,
  parseJsonObjectFromLlm,
  type ReflectionLlmCaller,
  type ReflectionRunResult,
} from './memoryReflector.js';

interface BufferedCompactionEntry {
  role: string;
  text: string;
}

export interface CompactionFlushEnqueueParams {
  sessionId: string;
  workspaceRoot: string;
  prunedMessages: ChatMessage[];
  mode: MemoryLearningMode;
  llmCaller?: ReflectionLlmCaller;
  onLearned?: (result: ReflectionRunResult) => void;
}

/**
 * Buffers pruned conversation messages during context compaction and flushes
 * durable decisions, facts, or preferences to long-term memory asynchronously.
 */
export class MemoryCompactionFlusher {
  private readonly minMessages: number;
  private readonly minChars: number;
  private readonly buffersBySession = new Map<string, BufferedCompactionEntry[]>();
  private readonly pendingChains = new Map<string, Promise<void>>();

  constructor(
    private readonly memoryService: MemoryService,
    private readonly reflector: MemoryReflector,
    options?: { minMessages?: number; minChars?: number },
  ) {
    void this.memoryService;
    this.minMessages = options?.minMessages ?? 2;
    this.minChars = options?.minChars ?? 200;
  }

  public enqueue(params: CompactionFlushEnqueueParams): void {
    if (params.mode !== 'auto' || !params.llmCaller) {
      return;
    }

    const buffer = this.buffersBySession.get(params.sessionId) ?? [];

    for (const msg of params.prunedMessages) {
      const rawContent = typeof msg.content === 'string' ? msg.content.trim() : '';
      if (!rawContent) continue;
      if (rawContent.startsWith('[SYSTEM_NOTIFICATION')) continue;

      const redactedContent = redactSecrets(rawContent).text;
      const text =
        msg.role === 'tool' || redactedContent.length > 600
          ? redactedContent.slice(0, 600)
          : redactedContent;

      buffer.push({ role: msg.role, text });
    }

    if (buffer.length === 0) {
      return;
    }
    this.buffersBySession.set(params.sessionId, buffer);

    const totalChars = buffer.reduce((sum, entry) => sum + entry.text.length, 0);
    if (buffer.length < this.minMessages || totalChars < this.minChars) {
      return;
    }

    const drained = buffer.splice(0, buffer.length);
    const { sessionId, workspaceRoot, llmCaller, onLearned } = params;

    const prev = this.pendingChains.get(sessionId) ?? Promise.resolve();
    const nextChain: Promise<void> = prev
      .catch(() => {})
      .then(async () => {
        try {
          await this.flushBatch({
            sessionId,
            workspaceRoot,
            entries: drained,
            llmCaller,
            onLearned,
          });
        } catch (err) {
          console.warn('[MemoryCompactionFlusher] Failed to flush pruned context:', err);
        }
      })
      .finally(() => {
        if (this.pendingChains.get(sessionId) === nextChain) {
          this.pendingChains.delete(sessionId);
        }
      });

    this.pendingChains.set(sessionId, nextChain);
  }

  public async awaitPending(sessionId?: string): Promise<void> {
    if (sessionId) {
      const chain = this.pendingChains.get(sessionId);
      if (chain) {
        await chain;
      }
      return;
    }
    await Promise.allSettled(Array.from(this.pendingChains.values()));
  }

  public clearSession(sessionId?: string): void {
    if (sessionId) {
      this.buffersBySession.delete(sessionId);
      this.pendingChains.delete(sessionId);
    } else {
      this.buffersBySession.clear();
      this.pendingChains.clear();
    }
  }

  private async flushBatch(params: {
    sessionId: string;
    workspaceRoot: string;
    entries: BufferedCompactionEntry[];
    llmCaller: ReflectionLlmCaller;
    onLearned?: (result: ReflectionRunResult) => void;
  }): Promise<void> {
    const systemPrompt = [
      'You are a pre-compaction memory flush assistant for a coding agent.',
      'The following conversation messages are about to be pruned from active context.',
      'Extract up to 2 durable decisions, project facts, pitfalls, or user preferences that must not be lost after context compaction.',
      'Skip transient tool outputs or trivial chatter. Never include secrets, tokens, or API keys.',
      'Return strictly valid JSON: { "candidates": [ ... ] } with at most 2 items.',
      'Each candidate must have: scope ("global" | "workspace"), category ("preference" | "fact" | "procedural" | "pitfall" | "decision"), title, content, triggerCondition (optional), tags (string[]), relatedFiles (string[]), confidence (0..1).',
      'If nothing needs to be preserved, return { "candidates": [] }.',
    ].join('\n');

    const prompt = redactSecrets(
      params.entries
        .map((entry, idx) => `[${idx + 1}] (${entry.role}): ${entry.text}`)
        .join('\n\n'),
    ).text;

    const raw = await params.llmCaller(prompt, systemPrompt);
    const parsed = parseJsonObjectFromLlm(raw);
    if (!parsed || !Array.isArray(parsed.candidates)) {
      return;
    }

    const candidates = normalizeReflectionCandidates(parsed.candidates, 2);
    if (candidates.length === 0) {
      return;
    }

    const result = await this.reflector.consolidateCandidates(
      candidates,
      {
        workspaceRoot: params.workspaceRoot,
        sessionId: params.sessionId,
        defaultSource: 'compaction_flush',
      },
      params.llmCaller,
    );

    if (result.learnedMemories.length > 0) {
      params.onLearned?.(result);
    }
  }
}
