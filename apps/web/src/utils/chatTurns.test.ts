import { describe, it, expect } from 'vitest';
import {
  extractTurnAnchors,
  formatTurnAnchorLabel,
  groupMessagesIntoTurns,
  resolveActiveTurnIndex,
  type ChatTurn,
} from './chatTurns.js';
import type { ChatMessage } from '@harni/types';

describe('chatTurns utility', () => {
  it('returns empty array when messages is empty', () => {
    expect(groupMessagesIntoTurns([], false)).toEqual([]);
  });

  it('correctly handles simple Q&A without tools', () => {
    const messages: ChatMessage[] = [
      {
        id: 'msg_user_1',
        role: 'user',
        content: 'Hello, what can you do?',
        timestamp: 1000,
      },
      {
        id: 'msg_asst_1',
        role: 'assistant',
        content: 'I am your coding assistant!',
        timestamp: 1001,
      },
    ];

    const turns = groupMessagesIntoTurns(messages, false);
    expect(turns).toHaveLength(1);
    expect(turns[0].userMessage?.content).toBe('Hello, what can you do?');
    expect(turns[0].intermediateCommands).toHaveLength(0);
    expect(turns[0].finalAssistantMessage?.content).toBe('I am your coding assistant!');
    expect(turns[0].isFinished).toBe(true);
  });

  it('groups intermediate tool and command messages into intermediateCommands', () => {
    const messages: ChatMessage[] = [
      {
        id: 'msg_user_1',
        role: 'user',
        content: 'Run tests and fix issues',
        timestamp: 1000,
      },
      {
        id: 'msg_asst_step1',
        role: 'assistant',
        content: '',
        thinking: 'Let me run the test suite.',
        toolCalls: [{ id: 'tc_1', name: 'execute_command', arguments: { command: 'npm test' } }],
        timestamp: 1001,
      },
      {
        id: 'msg_tool_1',
        role: 'tool',
        name: 'execute_command',
        content: 'FAIL src/index.test.ts',
        toolCallId: 'tc_1',
        toolResult: { isError: false, output: 'FAIL src/index.test.ts', summary: 'execute_command (npm test)' },
        timestamp: 1002,
      },
      {
        id: 'msg_tool_2',
        role: 'tool',
        name: 'replace_file_content',
        content: 'Success',
        toolCallId: 'tc_2',
        toolResult: { isError: false, output: 'File updated', summary: 'replace_file_content src/index.ts' },
        timestamp: 1003,
      },
      {
        id: 'msg_asst_final',
        role: 'assistant',
        content: 'All issues fixed and tests pass now!',
        timestamp: 1004,
      },
    ];

    const turns = groupMessagesIntoTurns(messages, false);
    expect(turns).toHaveLength(1);
    expect(turns[0].userMessage?.id).toBe('msg_user_1');
    expect(turns[0].intermediateCommands).toHaveLength(3); // asst_step1, tool_1, tool_2
    expect(turns[0].finalAssistantMessage?.id).toBe('msg_asst_final');
    expect(turns[0].finalAssistantMessage?.content).toBe('All issues fixed and tests pass now!');
    expect(turns[0].isFinished).toBe(true);
  });

  it('marks isFinished = false on the latest turn when isBusy is true', () => {
    const messages: ChatMessage[] = [
      {
        id: 'msg_user_1',
        role: 'user',
        content: 'Check directory contents',
        timestamp: 1000,
      },
      {
        id: 'msg_tool_1',
        role: 'tool',
        name: 'list_files',
        content: 'src package.json',
        toolResult: { isError: false, output: 'src\npackage.json', summary: 'list_files' },
        timestamp: 1001,
      },
    ];

    const turns = groupMessagesIntoTurns(messages, true);
    expect(turns).toHaveLength(1);
    expect(turns[0].userMessage?.id).toBe('msg_user_1');
    expect(turns[0].intermediateCommands).toHaveLength(1);
    expect(turns[0].finalAssistantMessage).toBeUndefined();
    expect(turns[0].isFinished).toBe(false);
  });

  it('handles multi-turn dialogues with previous turns marked isFinished = true', () => {
    const messages: ChatMessage[] = [
      // Turn 1
      {
        id: 'msg_user_1',
        role: 'user',
        content: 'Turn 1 prompt',
        timestamp: 1000,
      },
      {
        id: 'msg_tool_1',
        role: 'tool',
        content: 'tool 1 result',
        timestamp: 1001,
      },
      {
        id: 'msg_asst_1',
        role: 'assistant',
        content: 'Turn 1 answer',
        timestamp: 1002,
      },
      // Turn 2 (running)
      {
        id: 'msg_user_2',
        role: 'user',
        content: 'Turn 2 prompt',
        timestamp: 2000,
      },
      {
        id: 'msg_tool_2',
        role: 'tool',
        content: 'tool 2 result',
        timestamp: 2001,
      },
    ];

    const turns = groupMessagesIntoTurns(messages, true);
    expect(turns).toHaveLength(2);

    // Turn 1
    expect(turns[0].userMessage?.content).toBe('Turn 1 prompt');
    expect(turns[0].intermediateCommands).toHaveLength(1);
    expect(turns[0].finalAssistantMessage?.content).toBe('Turn 1 answer');
    expect(turns[0].isFinished).toBe(true);

    // Turn 2
    expect(turns[1].userMessage?.content).toBe('Turn 2 prompt');
    expect(turns[1].intermediateCommands).toHaveLength(1);
    expect(turns[1].finalAssistantMessage).toBeUndefined();
    expect(turns[1].isFinished).toBe(false);
  });

  it('handles leading assistant messages before any user prompt', () => {
    const messages: ChatMessage[] = [
      {
        id: 'msg_asst_greeting',
        role: 'assistant',
        content: 'Welcome to Coding Agent!',
        timestamp: 500,
      },
      {
        id: 'msg_user_1',
        role: 'user',
        content: 'Hi',
        timestamp: 1000,
      },
      {
        id: 'msg_asst_1',
        role: 'assistant',
        content: 'Hello!',
        timestamp: 1001,
      },
    ];

    const turns = groupMessagesIntoTurns(messages, false);
    expect(turns).toHaveLength(2);
    expect(turns[0].userMessage).toBeUndefined();
    expect(turns[0].finalAssistantMessage?.content).toBe('Welcome to Coding Agent!');
    expect(turns[1].userMessage?.content).toBe('Hi');
    expect(turns[1].finalAssistantMessage?.content).toBe('Hello!');
  });

  describe('formatTurnAnchorLabel', () => {
    it('collapses whitespace in user message and truncates with ellipsis', () => {
      const turn: ChatTurn = {
        id: 'turn_1',
        userMessage: {
          id: 'u1',
          role: 'user',
          content: '  第一行\n\n   第二行   很多空白與超長文字內容  ',
          timestamp: 1000,
        },
        intermediateCommands: [],
        isFinished: true,
      };

      expect(formatTurnAnchorLabel(turn, 80)).toBe('第一行 第二行 很多空白與超長文字內容');
      expect(formatTurnAnchorLabel(turn, 10)).toBe('第一行 第二行 很…');
    });

    it('formats single and multiple attachment labels when user text is empty', () => {
      const singleAttachmentTurn: ChatTurn = {
        id: 'turn_att_1',
        userMessage: {
          id: 'u1',
          role: 'user',
          content: '   ',
          attachments: [{ id: 'a1', name: 'screenshot.png', size: 120, type: 'image/png' }],
          timestamp: 1000,
        },
        intermediateCommands: [],
        isFinished: true,
      };
      expect(formatTurnAnchorLabel(singleAttachmentTurn)).toBe('[附件] screenshot.png');

      const multiAttachmentTurn: ChatTurn = {
        id: 'turn_att_2',
        userMessage: {
          id: 'u2',
          role: 'user',
          content: '',
          attachments: [
            { id: 'a1', name: 'main.ts', size: 10, type: 'text/plain' },
            { id: 'a2', name: 'utils.ts', size: 20, type: 'text/plain' },
            { id: 'a3', name: 'test.ts', size: 30, type: 'text/plain' },
          ],
          timestamp: 1000,
        },
        intermediateCommands: [],
        isFinished: true,
      };
      expect(formatTurnAnchorLabel(multiAttachmentTurn)).toBe('[附件] main.ts 等 3 個檔案');
    });

    it('falls back to assistant content or default placeholder', () => {
      const assistantOnlyTurn: ChatTurn = {
        id: 'turn_asst',
        intermediateCommands: [],
        finalAssistantMessage: {
          id: 'a1',
          role: 'assistant',
          content: 'Hello\nworld',
          timestamp: 1000,
        },
        isFinished: true,
      };
      expect(formatTurnAnchorLabel(assistantOnlyTurn)).toBe('Hello world');

      const emptyTurn: ChatTurn = {
        id: 'turn_empty',
        intermediateCommands: [],
        isFinished: true,
      };
      expect(formatTurnAnchorLabel(emptyTurn)).toBe('對話輪次');
    });
  });

  describe('extractTurnAnchors', () => {
    it('extracts turn metadata including commandCount, hasError, timestamp fallback, and attachmentCount', () => {
      const turns: ChatTurn[] = [
        {
          id: 'turn_u1',
          userMessage: {
            id: 'u1',
            role: 'user',
            content: 'Run suite',
            attachments: [{ id: 'att1', name: 'log.txt', size: 10, type: 'text/plain' }],
            timestamp: 1000,
          },
          intermediateCommands: [
            { id: 'a_think', role: 'assistant', content: 'thinking', timestamp: 1001 },
            {
              id: 't1',
              role: 'tool',
              content: 'ok',
              toolResult: { isError: false, output: 'ok' },
              timestamp: 1002,
            },
            {
              id: 't2',
              role: 'tool',
              content: 'FAILED step',
              toolResult: { isError: true, output: 'err' },
              timestamp: 1003,
            },
          ],
          finalAssistantMessage: {
            id: 'a_final',
            role: 'assistant',
            content: 'Done',
            timestamp: 1004,
          },
          isFinished: true,
        },
        {
          id: 'turn_2',
          intermediateCommands: [
            { id: 'a_step', role: 'assistant', content: 'planning', timestamp: 2000 },
          ],
          isFinished: false,
        },
        {
          id: 'turn_3',
          intermediateCommands: [
            { id: 't_fail_text', role: 'tool', content: 'Build Fail detected', timestamp: 3000 },
          ],
          finalAssistantMessage: {
            id: 'a3',
            role: 'assistant',
            content: 'Checked',
            timestamp: 3005,
          },
          isFinished: true,
        },
      ];

      const anchors = extractTurnAnchors(turns);
      expect(anchors).toHaveLength(3);

      expect(anchors[0]).toEqual({
        id: 'turn_u1',
        turnIndex: 0,
        turnNumber: 1,
        label: 'Run suite',
        timestamp: 1000,
        commandCount: 2,
        isFinished: true,
        hasError: true,
        attachmentCount: 1,
      });

      expect(anchors[1]).toEqual({
        id: 'turn_2',
        turnIndex: 1,
        turnNumber: 2,
        label: '對話輪次',
        timestamp: 2000,
        commandCount: 1,
        isFinished: false,
        hasError: false,
        attachmentCount: 0,
      });

      expect(anchors[2]).toEqual({
        id: 'turn_3',
        turnIndex: 2,
        turnNumber: 3,
        label: 'Checked',
        timestamp: 3005,
        commandCount: 1,
        isFinished: true,
        hasError: true,
        attachmentCount: 0,
      });
    });
  });

  describe('resolveActiveTurnIndex', () => {
    const items = [
      { index: 0, start: 0, end: 200 },
      { index: 1, start: 220, end: 500 },
      { index: 2, start: 500, end: 900 },
    ];

    it('handles empty turns and empty virtual items', () => {
      expect(resolveActiveTurnIndex(items, 0, 0, 500, 900)).toBe(-1);
      expect(resolveActiveTurnIndex([], 3, 0, 500, 900)).toBe(0);
    });

    it('returns last turn when scrolled near the bottom', () => {
      expect(resolveActiveTurnIndex(items, 5, 480, 400, 900)).toBe(4);
    });

    it('resolves active turn using anchorLine = scrollTop + min(clientHeight * 0.25, 140)', () => {
      // anchorLine = 0 + min(100, 140) = 100 -> inside item 0 [0, 200)
      expect(resolveActiveTurnIndex(items, 3, 0, 400, 1500)).toBe(0);
      // anchorLine = 150 + 140 = 290 -> inside item 1 [220, 500)
      expect(resolveActiveTurnIndex(items, 3, 150, 800, 1500)).toBe(1);
      // Gap between 200 and 220: scrollTop=110, clientHeight=400 -> anchorLine=210 -> falls back to last item with start <= 210 (index 0)
      expect(resolveActiveTurnIndex(items, 3, 110, 400, 1500)).toBe(0);
    });

    it('falls back to first virtual item if anchorLine precedes all items and clamps to bounds', () => {
      const shiftedItems = [
        { index: 2, start: 400, end: 700 },
        { index: 99, start: 700, end: 1000 },
      ];
      expect(resolveActiveTurnIndex(shiftedItems, 5, 0, 200, 1500)).toBe(2);
      expect(resolveActiveTurnIndex(shiftedItems, 5, 650, 400, 1500)).toBe(4);
    });
  });
});
