import { describe, it, expect } from 'vitest';
import type { FileNode } from '@harni/types';
import {
  detectAtMention,
  removeAtMentionToken,
  flattenFileTree,
  filterFileMentions,
  type WorkspaceFileMention,
} from './chatInputMentions.js';

describe('chatInputMentions', () => {
  describe('detectAtMention', () => {
    it('detects @ mention at start of input or after whitespace', () => {
      expect(detectAtMention('@', 1)).toEqual({ startIndex: 0, endIndex: 1, query: '' });
      expect(detectAtMention('@src/app', 8)).toEqual({
        startIndex: 0,
        endIndex: 8,
        query: 'src/app',
      });
      expect(detectAtMention('check @utils/chat', 17)).toEqual({
        startIndex: 6,
        endIndex: 17,
        query: 'utils/chat',
      });
      expect(detectAtMention('line1\n@readme', 13)).toEqual({
        startIndex: 6,
        endIndex: 13,
        query: 'readme',
      });
    });

    it('returns null for email-like strings or completed tokens with space', () => {
      expect(detectAtMention('foo@bar.com', 11)).toBeNull();
      expect(detectAtMention('contact user@example.org please', 24)).toBeNull();
      expect(detectAtMention('check @src/app.ts next', 22)).toBeNull();
      expect(detectAtMention('plain text', 5)).toBeNull();
    });

    it('detects @ mention accurately when cursor is in the middle of text', () => {
      const text = 'inspect @chat please';
      expect(detectAtMention(text, 13)).toEqual({
        startIndex: 8,
        endIndex: 13,
        query: 'chat',
      });
    });
  });

  describe('removeAtMentionToken', () => {
    it('removes @query token cleanly without leaving double spaces', () => {
      expect(
        removeAtMentionToken('@src/app.ts', { startIndex: 0, endIndex: 11, query: 'src/app.ts' }),
      ).toBe('');
      expect(
        removeAtMentionToken('@app please fix', { startIndex: 0, endIndex: 4, query: 'app' }),
      ).toBe('please fix');
      expect(
        removeAtMentionToken('check @app please', { startIndex: 6, endIndex: 10, query: 'app' }),
      ).toBe('check please');
      expect(
        removeAtMentionToken('check @app', { startIndex: 6, endIndex: 10, query: 'app' }),
      ).toBe('check ');
    });
  });

  describe('flattenFileTree & filterFileMentions', () => {
    const tree: FileNode[] = [
      {
        name: 'src',
        path: 'src',
        type: 'directory',
        children: [
          { name: 'index.ts', path: 'src\\index.ts', type: 'file' },
          {
            name: 'utils',
            path: 'src/utils',
            type: 'directory',
            children: [
              { name: 'chatPanel.ts', path: 'src/utils/chatPanel.ts', type: 'file' },
            ],
          },
        ],
      },
      { name: 'README.md', path: 'README.md', type: 'file' },
    ];

    it('flattens hierarchical FileNode tree with POSIX separators', () => {
      const flat = flattenFileTree(tree);
      expect(flat.map((f) => f.path)).toEqual([
        'src',
        'src/index.ts',
        'src/utils',
        'src/utils/chatPanel.ts',
        'README.md',
      ]);
    });

    it('deduplicates and ranks filename prefix > filename contains > path contains', () => {
      const items: WorkspaceFileMention[] = [
        { path: 'apps/chat/helper.ts', name: 'helper.ts', type: 'file' },
        { path: 'src/my_chat.ts', name: 'my_chat.ts', type: 'file' },
        { path: 'src/chatInput.ts', name: 'chatInput.ts', type: 'file' },
        { path: 'src\\chatInput.ts', name: 'chatInput.ts', type: 'file' },
      ];

      const filtered = filterFileMentions(items, 'chat', 10);
      expect(filtered.map((f) => f.path)).toEqual([
        'src/chatInput.ts',
        'src/my_chat.ts',
        'apps/chat/helper.ts',
      ]);
    });
  });
});
