import type { ChatMessage } from '@harni/types';

export interface ChatTurn {
  id: string;
  userMessage?: ChatMessage;
  intermediateCommands: ChatMessage[];
  finalAssistantMessage?: ChatMessage;
  isFinished: boolean;
}

/**
 * Builds a single turn object from a set of turn messages.
 */
function buildTurn(
  turnId: string,
  turnMessages: ChatMessage[],
  isFinished: boolean,
): ChatTurn {
  let userMessage: ChatMessage | undefined;
  const remainingMessages: ChatMessage[] = [];

  for (const msg of turnMessages) {
    if (msg.role === 'user' && !userMessage) {
      userMessage = msg;
    } else {
      remainingMessages.push(msg);
    }
  }

  // Find the last assistant message in remainingMessages to serve as the final answer
  let finalAssistantMessageIndex = -1;
  for (let i = remainingMessages.length - 1; i >= 0; i--) {
    if (remainingMessages[i].role === 'assistant') {
      finalAssistantMessageIndex = i;
      break;
    }
  }

  let finalAssistantMessage: ChatMessage | undefined;
  const intermediateCommands: ChatMessage[] = [];

  if (finalAssistantMessageIndex !== -1) {
    finalAssistantMessage = remainingMessages[finalAssistantMessageIndex];
    for (let i = 0; i < remainingMessages.length; i++) {
      if (i !== finalAssistantMessageIndex) {
        intermediateCommands.push(remainingMessages[i]);
      }
    }
  } else {
    // No assistant message yet (tools running or user-only message)
    intermediateCommands.push(...remainingMessages);
  }

  return {
    id: userMessage?.id ? `turn_${userMessage.id}` : turnId,
    userMessage,
    intermediateCommands,
    finalAssistantMessage,
    isFinished,
  };
}

/**
 * Groups a flat array of ChatMessage items into structured dialogue turns.
 * - Each turn starts with a user message (or initial non-user messages if before first prompt).
 * - Intermediate tool execution messages and transitional messages are collected into intermediateCommands.
 * - The final assistant message represents the final generated answer.
 * - If isBusy is true, the latest turn is marked as isFinished = false; previous turns are isFinished = true.
 */
export function groupMessagesIntoTurns(
  messages: ChatMessage[],
  isBusy: boolean,
): ChatTurn[] {
  if (!messages || messages.length === 0) {
    return [];
  }

  const turns: ChatTurn[] = [];
  let currentTurnMessages: ChatMessage[] = [];
  let currentTurnIndex = 0;

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];

    if (msg.role === 'user') {
      if (currentTurnMessages.length > 0) {
        turns.push(buildTurn(`turn_${currentTurnIndex++}`, currentTurnMessages, true));
        currentTurnMessages = [];
      }
    }
    currentTurnMessages.push(msg);
  }

  if (currentTurnMessages.length > 0) {
    turns.push(buildTurn(`turn_${currentTurnIndex}`, currentTurnMessages, !isBusy));
  }

  return turns;
}

export interface TurnAnchorItem {
  id: string;
  turnIndex: number;
  turnNumber: number;
  label: string;
  timestamp?: number;
  commandCount: number;
  isFinished: boolean;
  hasError: boolean;
  attachmentCount: number;
}

export interface VirtualItemRange {
  index: number;
  start: number;
  end: number;
}

function collapseAndTruncate(text: string, maxLength: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  if (maxLength <= 0) return '';
  if (normalized.length <= maxLength) return normalized;
  if (maxLength === 1) return '…';
  return `${normalized.slice(0, maxLength - 1)}…`;
}

/**
 * Formats a concise single-line preview label for a turn anchor.
 */
export function formatTurnAnchorLabel(turn: ChatTurn, maxLength = 80): string {
  const userContent = turn.userMessage?.content;
  if (userContent) {
    const collapsed = collapseAndTruncate(userContent, maxLength);
    if (collapsed) return collapsed;
  }

  const attachments = turn.userMessage?.attachments;
  if (attachments && attachments.length > 0) {
    const attachmentSummary =
      attachments.length === 1
        ? `[附件] ${attachments[0].name}`
        : `[附件] ${attachments[0].name} 等 ${attachments.length} 個檔案`;
    const collapsedAttachment = collapseAndTruncate(attachmentSummary, maxLength);
    if (collapsedAttachment) return collapsedAttachment;
  }

  const assistantContent = turn.finalAssistantMessage?.content;
  if (assistantContent) {
    const collapsedAssistant = collapseAndTruncate(assistantContent, maxLength);
    if (collapsedAssistant) return collapsedAssistant;
  }

  return '對話輪次';
}

/**
 * Extracts anchor metadata for every dialogue turn to power the floating navigation rail.
 */
export function extractTurnAnchors(turns: readonly ChatTurn[]): TurnAnchorItem[] {
  return turns.map((turn, index) => {
    const toolMessages = turn.intermediateCommands.filter(
      (m) => m.role === 'tool' || Boolean(m.toolResult),
    );
    const commandCount =
      toolMessages.length > 0 ? toolMessages.length : turn.intermediateCommands.length;
    const hasError = turn.intermediateCommands.some(
      (m) =>
        Boolean(m.toolResult?.isError) ||
        (m.role === 'tool' && Boolean(m.content?.toLowerCase().includes('fail'))),
    );
    const timestamp =
      turn.userMessage?.timestamp ??
      turn.finalAssistantMessage?.timestamp ??
      turn.intermediateCommands[0]?.timestamp;
    const attachmentCount = turn.userMessage?.attachments?.length ?? 0;

    return {
      id: turn.id,
      turnIndex: index,
      turnNumber: index + 1,
      label: formatTurnAnchorLabel(turn),
      timestamp,
      commandCount,
      isFinished: turn.isFinished,
      hasError,
      attachmentCount,
    };
  });
}

/**
 * Resolves the currently active turn index based on virtualized item bounds and scroll viewport.
 */
export function resolveActiveTurnIndex(
  virtualItems: readonly VirtualItemRange[],
  totalTurns: number,
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
): number {
  if (totalTurns <= 0) return -1;
  if (virtualItems.length === 0) return 0;

  if (scrollHeight > 0 && clientHeight > 0 && scrollTop + clientHeight >= scrollHeight - 24) {
    return totalTurns - 1;
  }

  const anchorLine = scrollTop + Math.min(clientHeight * 0.25, 140);
  let resolvedIndex: number | undefined;

  for (const item of virtualItems) {
    if (item.start <= anchorLine && item.end > anchorLine) {
      resolvedIndex = item.index;
      break;
    }
  }

  if (resolvedIndex === undefined) {
    for (let i = virtualItems.length - 1; i >= 0; i--) {
      if (virtualItems[i].start <= anchorLine) {
        resolvedIndex = virtualItems[i].index;
        break;
      }
    }
  }

  if (resolvedIndex === undefined) {
    resolvedIndex = virtualItems[0].index;
  }

  return Math.max(0, Math.min(totalTurns - 1, resolvedIndex));
}
