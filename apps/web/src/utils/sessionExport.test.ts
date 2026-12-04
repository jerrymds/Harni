import { describe, it, expect, vi } from 'vitest';
import type { ChatSession } from '@harni/types';
import { downloadMarkdownFile, exportSessionToMarkdown } from './sessionExport.js';

describe('sessionExport utilities', () => {
  it('formats session metadata, user/assistant/tool messages, and thinking into GFM Markdown', () => {
    const session: ChatSession = {
      id: 'sess_exp_1',
      title: 'Refactor Auth Flow',
      mode: 'code',
      provider: 'anthropic',
      model: 'claude-3-5-sonnet',
      createdAt: new Date('2026-01-15T10:30:00.000Z').getTime(),
      messageCount: 3,
      messages: [
        {
          id: 'm1',
          role: 'user',
          content: 'Please audit login.ts',
          timestamp: new Date('2026-01-15T10:30:05.000Z').getTime(),
        },
        {
          id: 'm2',
          role: 'assistant',
          thinking: 'Checking token validation.',
          content: 'Found an expiry check issue.',
          toolCalls: [{ id: 'tc1', name: 'read_file', arguments: { path: 'src/login.ts' } }],
          timestamp: new Date('2026-01-15T10:30:10.000Z').getTime(),
        },
        {
          id: 'm3',
          role: 'tool',
          name: 'read_file',
          toolCallId: 'tc1',
          content: '',
          toolResult: {
            toolCallId: 'tc1',
            summary: 'Read 42 lines',
            output: 'export function login() {}',
          },
          timestamp: new Date('2026-01-15T10:30:11.000Z').getTime(),
        },
      ],
    };

    const md = exportSessionToMarkdown(session);
    expect(md).toContain('# Refactor Auth Flow');
    expect(md).toContain('- **Mode:** code');
    expect(md).toContain('- **Model:** anthropic / claude-3-5-sonnet');
    expect(md).toContain('## 👤 User');
    expect(md).toContain('Please audit login.ts');
    expect(md).toContain('## 🤖 Assistant');
    expect(md).toContain('<summary>Thinking</summary>');
    expect(md).toContain('Checking token validation.');
    expect(md).toContain('Found an expiry check issue.');
    expect(md).toContain('`read_file`');
    expect(md).toContain('### 🛠️ Tool: `read_file`');
    expect(md).toContain('Read 42 lines');
    expect(md).toContain('export function login() {}');
  });

  it('triggers anchor download and revokes object URL cleanly', () => {
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-url');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    downloadMarkdownFile('my/bad:title?.md', '# Hello');

    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-url');

    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
    clickSpy.mockRestore();
  });
});
