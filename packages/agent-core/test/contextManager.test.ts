import { describe, it, expect } from 'vitest';
import { ContextManager } from '../src/index.js';

describe('ContextManager', () => {
  it('records messages and estimates tokens', () => {
    const ctx = new ContextManager();
    ctx.addMessage({ id: '1', role: 'user', content: 'Hello Agent', timestamp: Date.now() });
    ctx.addMessage({ id: '2', role: 'assistant', content: 'Hello User! I can help you code.', timestamp: Date.now() });

    expect(ctx.getMessages().length).toBe(2);
    expect(ctx.estimateTokens()).toBeGreaterThan(0);
  });

  it('allows clearing and resetting context', () => {
    const ctx = new ContextManager();
    ctx.addMessage({ id: '1', role: 'user', content: 'Hello', timestamp: Date.now() });
    expect(ctx.getMessages().length).toBe(1);

    ctx.clear();
    expect(ctx.getMessages().length).toBe(0);
  });

  it('prunes oversized tool message content even in early turns when exceeding maxContextTokens', () => {
    // Set a lower threshold for test
    const ctx = new ContextManager({ maxContextTokens: 1000 });
    ctx.addMessage({ id: '1', role: 'user', content: 'Search for 0050', timestamp: Date.now() });
    ctx.addMessage({ id: '2', role: 'assistant', content: 'Calling tool', timestamp: Date.now() });

    const hugeOutput = 'MATCH_LINE '.repeat(3000); // 33,000 chars => ~8,250 tokens
    ctx.addMessage({
      id: '3',
      role: 'tool',
      content: hugeOutput,
      toolCallId: 'call_1',
      toolResult: { toolCallId: 'call_1', isError: false, output: hugeOutput },
      timestamp: Date.now(),
    });

    const messages = ctx.getMessages();
    const toolMsg = messages.find((m) => m.role === 'tool');
    expect(toolMsg).toBeDefined();
    // Tool message content should have been truncated
    expect(toolMsg!.content.length).toBeLessThan(hugeOutput.length);
    expect(toolMsg!.content).toContain('Context 管理器自動壓縮');
    // toolResult.output should also be compressed
    expect(typeof toolMsg!.toolResult?.output).toBe('string');
    expect(toolMsg!.toolResult!.output).toContain('Context 管理器自動壓縮');
  });

  it('does not double-count content and toolResult.output when estimating tool message tokens', () => {
    const ctx = new ContextManager({ maxContextTokens: 100000 });
    const text = 'x'.repeat(400); // 400 chars => 100 tokens
    ctx.addMessage({
      id: 't1',
      role: 'tool',
      content: text,
      toolCallId: 'call_1',
      toolResult: { toolCallId: 'call_1', isError: false, output: text },
      timestamp: Date.now(),
    });

    expect(ctx.estimateTokens()).toBe(100);

    // Fallback to toolResult.output when content is empty
    const ctxFallback = new ContextManager({ maxContextTokens: 100000 });
    ctxFallback.addMessage({
      id: 't2',
      role: 'tool',
      content: '',
      toolCallId: 'call_2',
      toolResult: { toolCallId: 'call_2', isError: false, output: text },
      timestamp: Date.now(),
    });

    expect(ctxFallback.estimateTokens()).toBe(100);
  });

  it('prunes assistant(toolCalls) + trailing tool results as an atomic group without leaving orphan tools', () => {
    const pruned: any[] = [];
    // Each 40 chars = 10 tokens. Max 30 tokens fits ~120 chars.
    const ctx = new ContextManager({
      maxContextTokens: 30,
      slidingWindowTurnLimit: 10,
      onMessagesPruned: (msgs) => pruned.push(...msgs),
    });

    ctx.setMessages([
      { id: 'u0', role: 'user', content: 'A'.repeat(40), timestamp: 1 },
      {
        id: 'a1',
        role: 'assistant',
        content: 'B'.repeat(40),
        toolCalls: [{ id: 'tc1', name: 't1', arguments: {} }, { id: 'tc2', name: 't2', arguments: {} }],
        timestamp: 2,
      },
      {
        id: 'tr1',
        role: 'tool',
        content: 'C'.repeat(40),
        toolCallId: 'tc1',
        toolResult: { toolCallId: 'tc1', isError: false, output: 'C'.repeat(40) },
        timestamp: 3,
      },
      {
        id: 'tr2',
        role: 'tool',
        content: 'D'.repeat(40),
        toolCallId: 'tc2',
        toolResult: { toolCallId: 'tc2', isError: false, output: 'D'.repeat(40) },
        timestamp: 4,
      },
      { id: 'u1', role: 'user', content: 'E'.repeat(40), timestamp: 5 },
    ]);

    const remaining = ctx.getMessages();
    expect(remaining.map((m) => m.id)).toEqual(['u0', 'u1']);
    expect(pruned.map((m) => m.id)).toEqual(['a1', 'tr1', 'tr2']);
  });

  it('defensively removes orphan tool messages at index 1 and preserves index 0 + last atomic tool group', () => {
    const pruned: any[] = [];
    const ctx = new ContextManager({
      maxContextTokens: 25,
      slidingWindowTurnLimit: 2,
      onMessagesPruned: (msgs) => pruned.push(...msgs),
    });

    ctx.setMessages([
      { id: 'u0', role: 'user', content: 'A'.repeat(40), timestamp: 1 },
      { id: 'a_plain', role: 'assistant', content: 'B'.repeat(40), timestamp: 2 },
      {
        id: 'orphan_t',
        role: 'tool',
        content: 'C'.repeat(40),
        toolCallId: 'tc_missing',
        toolResult: { toolCallId: 'tc_missing', isError: false, output: 'C'.repeat(40) },
        timestamp: 3,
      },
      {
        id: 'a_last',
        role: 'assistant',
        content: 'D'.repeat(40),
        toolCalls: [{ id: 'tc_last', name: 'fn', arguments: {} }],
        timestamp: 4,
      },
      {
        id: 't_last',
        role: 'tool',
        content: 'E'.repeat(40),
        toolCallId: 'tc_last',
        toolResult: { toolCallId: 'tc_last', isError: false, output: 'E'.repeat(40) },
        timestamp: 5,
      },
    ]);

    const remaining = ctx.getMessages();
    // Should preserve u0 and the last atomic group [a_last, t_last] without orphan tool
    expect(remaining.map((m) => m.id)).toEqual(['u0', 'a_last', 't_last']);
    expect(pruned.map((m) => m.id)).toEqual(['a_plain', 'orphan_t']);
  });

  it('respects larger slidingWindowTurnLimit when retained messages fit within maxContextTokens', () => {
    const ctx = new ContextManager({
      maxContextTokens: 50,
      slidingWindowTurnLimit: 5,
    });

    // 7 messages of 40 chars (10 tokens each = 70 tokens > 50).
    // Pruning 2 middle messages leaves 5 messages = 50 tokens <= 50.
    ctx.setMessages([
      { id: 'm0', role: 'user', content: 'A'.repeat(40), timestamp: 1 },
      { id: 'm1', role: 'assistant', content: 'B'.repeat(40), timestamp: 2 },
      { id: 'm2', role: 'user', content: 'C'.repeat(40), timestamp: 3 },
      { id: 'm3', role: 'assistant', content: 'D'.repeat(40), timestamp: 4 },
      { id: 'm4', role: 'user', content: 'E'.repeat(40), timestamp: 5 },
      { id: 'm5', role: 'assistant', content: 'F'.repeat(40), timestamp: 6 },
      { id: 'm6', role: 'user', content: 'G'.repeat(40), timestamp: 7 },
    ]);

    expect(ctx.getMessages().map((m) => m.id)).toEqual(['m0', 'm3', 'm4', 'm5', 'm6']);
    expect(ctx.estimateTokens()).toBe(50);
  });

  it('forceCompact truncates tool outputs > 1200 chars, prunes middle messages, triggers onMessagesPruned, and reports accurate stats', () => {
    const pruned: Array<{ id: string }> = [];
    const ctx = new ContextManager({
      maxContextTokens: 200000,
      onMessagesPruned: (msgs) => pruned.push(...msgs),
    });

    const longToolOutput = 'A'.repeat(700) + 'MIDDLE_CONTENT' + 'Z'.repeat(700); // 1414 chars (> 1200)
    ctx.setMessages([
      { id: 'u0', role: 'user', content: 'Initial user prompt', timestamp: 1 },
      { id: 'a1', role: 'assistant', content: 'First middle reply', timestamp: 2 },
      { id: 'u1', role: 'user', content: 'Second middle prompt', timestamp: 3 },
      { id: 'a2', role: 'assistant', content: 'Second middle reply', timestamp: 4 },
      { id: 'u2', role: 'user', content: 'Recent user prompt 1', timestamp: 5 },
      {
        id: 'a3',
        role: 'assistant',
        content: 'Calling tool',
        toolCalls: [{ id: 'tc_recent', name: 'read_file', arguments: {} }],
        timestamp: 6,
      },
      {
        id: 't3',
        role: 'tool',
        content: longToolOutput,
        toolCallId: 'tc_recent',
        toolResult: { toolCallId: 'tc_recent', isError: false, output: longToolOutput },
        timestamp: 7,
      },
      { id: 'a4', role: 'assistant', content: 'Recent final reply', timestamp: 8 },
    ]);

    const stats = ctx.forceCompact(4);

    expect(stats.beforeCount).toBe(8);
    expect(stats.afterCount).toBe(5); // initial u0 + 4 recent messages
    expect(stats.prunedCount).toBe(3);
    expect(stats.afterTokens).toBeLessThan(stats.beforeTokens);
    expect(pruned.map((m) => m.id)).toEqual(['a1', 'u1', 'a2']);

    const remaining = ctx.getMessages();
    expect(remaining.map((m) => m.id)).toEqual(['u0', 'u2', 'a3', 't3', 'a4']);
    const toolMsg = remaining.find((m) => m.id === 't3');
    expect(toolMsg).toBeDefined();
    expect(toolMsg!.content).toContain('Context 管理器自動壓縮');
    expect(toolMsg!.content.startsWith('A'.repeat(600))).toBe(true);
    expect(toolMsg!.content.endsWith('Z'.repeat(400))).toBe(true);
    expect(toolMsg!.toolResult?.output).toBe(toolMsg!.content);
  });

  it('forceCompact handles empty or short history safely without throwing when onMessagesPruned throws', () => {
    const ctx = new ContextManager({
      onMessagesPruned: () => {
        throw new Error('flusher error');
      },
    });

    const emptyStats = ctx.forceCompact();
    expect(emptyStats).toEqual({
      beforeCount: 0,
      afterCount: 0,
      beforeTokens: 0,
      afterTokens: 0,
      prunedCount: 0,
    });

    ctx.setMessages([
      { id: 'u0', role: 'user', content: 'Start', timestamp: 1 },
      { id: 'a1', role: 'assistant', content: 'Middle', timestamp: 2 },
      { id: 'u1', role: 'user', content: 'End', timestamp: 3 },
    ]);

    const shortStats = ctx.forceCompact(1);
    expect(shortStats.prunedCount).toBe(1);
    expect(ctx.getMessages().map((m) => m.id)).toEqual(['u0', 'u1']);
  });
});

