import type { ChatMessage, TokenUsage } from '@harni/types';

export interface ContextManagerOptions {
  maxContextTokens?: number;
  slidingWindowTurnLimit?: number;
  onMessagesPruned?: (prunedMessages: ChatMessage[]) => void;
}

export class ContextManager {
  private messages: ChatMessage[] = [];
  private tokenUsage: TokenUsage = {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  };
  private maxContextTokens: number;
  private slidingWindowTurnLimit: number;
  private onMessagesPruned?: (prunedMessages: ChatMessage[]) => void;

  constructor(options: ContextManagerOptions = {}) {
    this.maxContextTokens = options.maxContextTokens ?? 160000;
    this.slidingWindowTurnLimit = options.slidingWindowTurnLimit ?? 30;
    this.onMessagesPruned = options.onMessagesPruned;
  }

  public setOnMessagesPruned(cb?: (prunedMessages: ChatMessage[]) => void): void {
    this.onMessagesPruned = cb;
  }

  public setMaxContextTokens(max: number): void {
    if (max > 0) {
      this.maxContextTokens = max;
      this.maybePrune();
    }
  }

  public getMaxContextTokens(): number {
    return this.maxContextTokens;
  }

  public addMessage(message: ChatMessage): void {
    this.messages.push(message);
    this.estimateTokens();
    this.maybePrune();
  }

  public setMessages(messages: ChatMessage[]): void {
    this.messages = [...messages];
    this.estimateTokens();
    this.maybePrune();
  }

  public getMessages(): ChatMessage[] {
    return [...this.messages];
  }

  public getTokenUsage(): TokenUsage {
    return { ...this.tokenUsage };
  }

  public setTokenUsage(usage: Partial<TokenUsage>): void {
    this.tokenUsage = {
      ...this.tokenUsage,
      ...usage,
      totalTokens: (usage.promptTokens ?? this.tokenUsage.promptTokens) +
        (usage.completionTokens ?? this.tokenUsage.completionTokens),
    };
  }

  public clear(): void {
    this.messages = [];
    this.tokenUsage = {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
  }

  /**
   * Estimate token usage based on characters (~4 chars/token heuristic)
   */
  public estimateTokens(): number {
    let totalChars = 0;
    for (const msg of this.messages) {
      if (msg.role === 'tool') {
        const toolText =
          msg.content ||
          (typeof msg.toolResult?.output === 'string'
            ? msg.toolResult.output
            : msg.toolResult?.output !== undefined && msg.toolResult?.output !== null
              ? JSON.stringify(msg.toolResult.output)
              : '');
        totalChars += toolText.length;
      } else {
        totalChars += msg.content ? msg.content.length : 0;
        if (msg.thinking) totalChars += msg.thinking.length;
        if (msg.toolCalls) {
          totalChars += JSON.stringify(msg.toolCalls).length;
        }
        if (msg.toolResult) {
          totalChars += JSON.stringify(msg.toolResult).length;
        }
      }
    }
    const estimated = Math.ceil(totalChars / 4);
    this.tokenUsage.promptTokens = estimated;
    this.tokenUsage.totalTokens = estimated + this.tokenUsage.completionTokens;
    return estimated;
  }

  private getAtomicGroupSizeAt(index: number): number {
    const msg = this.messages[index];
    if (!msg) return 0;
    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      let size = 1;
      while (
        index + size < this.messages.length &&
        this.messages[index + size]?.role === 'tool'
      ) {
        size++;
      }
      return size;
    }
    return 1;
  }

  private pruneOldestMiddleGroup(prunedBatch: ChatMessage[]): boolean {
    const groupSize = this.getAtomicGroupSizeAt(1);
    if (groupSize === 0 || 1 + groupSize >= this.messages.length) {
      return false;
    }
    const removed = this.messages.splice(1, groupSize);
    if (removed.length > 0) {
      prunedBatch.push(...removed);
      return true;
    }
    return false;
  }

  private truncateOversizedToolOutputs(
    threshold: number,
    headChars: number,
    tailChars: number,
  ): void {
    for (let i = 0; i < this.messages.length; i++) {
      const msg = this.messages[i];
      if (msg && msg.role === 'tool') {
        const rawContent =
          typeof msg.content === 'string' && msg.content.length > 0
            ? msg.content
            : typeof msg.toolResult?.output === 'string'
              ? msg.toolResult.output
              : '';

        if (rawContent && rawContent.length > threshold) {
          const compressed = `${rawContent.slice(0, headChars)}\n...[中間輸出已由 Context 管理器自動壓縮以節省 Token]...\n${rawContent.slice(-tailChars)}`;
          msg.content = compressed;
          if (msg.toolResult && typeof msg.toolResult.output === 'string') {
            msg.toolResult.output = compressed;
          }
        }
      }
    }
  }

  private removeOrphanToolMessages(prunedBatch: ChatMessage[]): void {
    while (
      this.messages.length > 1 &&
      this.messages[1]?.role === 'tool' &&
      !(
        this.messages[0]?.role === 'assistant' &&
        this.messages[0].toolCalls &&
        this.messages[0].toolCalls.length > 0
      )
    ) {
      const orphan = this.messages.splice(1, 1);
      if (orphan.length > 0) {
        prunedBatch.push(...orphan);
      }
    }
  }

  private notifyMessagesPruned(prunedBatch: ChatMessage[]): void {
    if (prunedBatch.length > 0 && this.onMessagesPruned) {
      try {
        this.onMessagesPruned(prunedBatch);
      } catch {
        // Non-blocking
      }
    }
  }

  /**
   * Force compact conversation context (e.g., via user /compact command),
   * truncating oversized tool outputs and pruning middle messages while keeping
   * the initial prompt and recent messages.
   */
  public forceCompact(keepRecentMessages = 6): {
    beforeCount: number;
    afterCount: number;
    beforeTokens: number;
    afterTokens: number;
    prunedCount: number;
  } {
    const beforeCount = this.messages.length;
    const beforeTokens = this.estimateTokens();

    // Stage 1: Truncate oversized tool outputs (> 1200 chars -> first 600 + marker + last 400)
    this.truncateOversizedToolOutputs(1200, 600, 400);

    // Stage 2: Prune oldest middle atomic groups while exceeding keepRecentMessages + 1
    const prunedBatch: ChatMessage[] = [];
    while (this.messages.length > keepRecentMessages + 1) {
      if (!this.pruneOldestMiddleGroup(prunedBatch)) break;
    }

    // Defensive check: remove any orphan tool messages left at index 1
    this.removeOrphanToolMessages(prunedBatch);

    const afterTokens = this.estimateTokens();
    this.notifyMessagesPruned(prunedBatch);

    return {
      beforeCount,
      afterCount: this.messages.length,
      beforeTokens,
      afterTokens,
      prunedCount: prunedBatch.length,
    };
  }

  /**
   * Multi-stage Context pruning to prevent context overflow:
   * 1. Preserves initial user prompt and latest active turns.
   * 2. Truncates middle oversized tool outputs.
   * 3. Drops oldest middle atomic groups if still exceeding token limits.
   */
  public maybePrune(): void {
    let estimatedTokens = this.estimateTokens();
    if (estimatedTokens <= this.maxContextTokens) return;

    // Stage 1: Truncate oversized tool outputs across messages
    this.truncateOversizedToolOutputs(2000, 1000, 600);

    estimatedTokens = this.estimateTokens();
    if (estimatedTokens <= this.maxContextTokens) return;

    // Stage 2: If still too large, slide window by removing oldest middle atomic groups
    // (respecting slidingWindowTurnLimit first, and if still over maxContextTokens,
    // retaining at least index 0 and the last valid message/group).
    const prunedBatch: ChatMessage[] = [];
    const minRetainedMessages = Math.max(2, this.slidingWindowTurnLimit);
    while (this.messages.length > minRetainedMessages && this.estimateTokens() > this.maxContextTokens) {
      if (!this.pruneOldestMiddleGroup(prunedBatch)) break;
    }

    while (this.estimateTokens() > this.maxContextTokens) {
      if (!this.pruneOldestMiddleGroup(prunedBatch)) break;
    }

    // Defensive check: remove any orphan tool messages left at index 1
    this.removeOrphanToolMessages(prunedBatch);

    this.estimateTokens();
    this.notifyMessagesPruned(prunedBatch);
  }
}

