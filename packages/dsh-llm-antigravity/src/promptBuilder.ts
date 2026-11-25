import * as crypto from 'node:crypto';
import {
  DshLlmError,
  type ContentBlock,
  type RequestMessage,
  type ToolSchema,
} from './dshTypes.js';

/**
 * Built-in Harni/agent tools that overlap with Antigravity CLI (`agy`) native ACP tools.
 * Used when `toolPolicy === 'allow'` (ACP hybrid mode).
 */
export const AGY_BUILTIN_OVERLAP_TOOLS = new Set([
  'read_file',
  'write_file',
  'write_to_file',
  'edit_file',
  'replace_file_content',
  'run_command',
  'execute_command',
  'list_files',
  'search_files',
]);

export interface NormalizedToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface NormalizedChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  toolCallId?: string;
  toolCalls?: NormalizedToolCall[];
}

export interface ExtractedTextToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  startIndex: number;
  endIndex: number;
}

const TOOL_CALL_HEADER_PATTERN = /Calling tool [`']?([a-zA-Z0-9_-]+)[`']?\s+with arguments:\s*/gi;
const TOOL_CALL_TRIGGER = 'calling tool';

/**
 * Sanitizes malformed JSON strings emitted by LLMs in text-formatted tool calls.
 */
export function sanitizeMalformedJson(raw: string): string {
  let result = '';
  let inString = false;
  const len = raw.length;

  for (let i = 0; i < len; i++) {
    const ch = raw[i]!;

    if (!inString) {
      if (ch === '"') {
        inString = true;
      }
      result += ch;
      continue;
    }

    if (ch === '"') {
      inString = false;
      result += ch;
      continue;
    }

    if (ch === '\\') {
      const next = i + 1 < len ? raw[i + 1]! : '';
      if (
        next === '"' ||
        next === '\\' ||
        next === '/' ||
        next === 'b' ||
        next === 'f' ||
        next === 'n' ||
        next === 'r' ||
        next === 't'
      ) {
        result += '\\' + next;
        i++;
        continue;
      }
      if (
        next === 'u' &&
        i + 5 < len &&
        /^[0-9a-fA-F]{4}$/.test(raw.slice(i + 2, i + 6))
      ) {
        result += raw.slice(i, i + 6);
        i += 5;
        continue;
      }
      result += '\\\\';
      continue;
    }

    const code = ch.charCodeAt(0);
    if (ch === '\n') {
      result += '\\n';
    } else if (ch === '\r') {
      result += '\\r';
    } else if (ch === '\t') {
      result += '\\t';
    } else if (code < 0x20) {
      result += '\\u' + code.toString(16).padStart(4, '0');
    } else {
      result += ch;
    }
  }

  return result;
}

function tryParseJsonObject(str: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(str);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    try {
      const sanitized = sanitizeMalformedJson(str);
      const parsed: unknown = JSON.parse(sanitized);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function parseToolCallArguments(rawArgs: string): Record<string, unknown> {
  const trimmed = (rawArgs || '').trim();
  if (!trimmed) return {};
  return tryParseJsonObject(trimmed) ?? { raw: rawArgs };
}

function assertNoImageBlocks(blocks: readonly ContentBlock[]): void {
  for (const block of blocks) {
    if (block.type === 'image') {
      throw new DshLlmError(
        'The Antigravity ACP adapter does not support binary image attachment blocks on the text wire path.',
        'UNSUPPORTED_CONTENT',
      );
    }
    if (block.type === 'tool-result') {
      assertNoImageBlocks(block.content);
    }
  }
}

function flattenTextBlocks(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

/**
 * Converts DeepSeek Harness `RequestMessage[]` and optional top-level `system`
 * string into normalized prompt-builder messages.
 */
export function convertDshMessages(
  messages: readonly RequestMessage[],
  topLevelSystem?: string,
): { systemPrompt: string; chatMessages: NormalizedChatMessage[] } {
  const systemParts: string[] = [];
  if (topLevelSystem && topLevelSystem.trim()) {
    systemParts.push(topLevelSystem.trim());
  }

  const chatMessages: NormalizedChatMessage[] = [];
  const toolCallNameById = new Map<string, string>();

  for (const msg of messages) {
    assertNoImageBlocks(msg.content);

    if (msg.role === 'system' || msg.role === 'developer') {
      const text = flattenTextBlocks(msg.content).trim();
      if (text) {
        systemParts.push(text);
      }
      continue;
    }

    if (msg.role === 'assistant') {
      const text = flattenTextBlocks(msg.content);
      const toolCalls: NormalizedToolCall[] = [];
      for (const block of msg.content) {
        if (block.type === 'tool-call') {
          const id = String(block.id);
          toolCallNameById.set(id, block.name);
          toolCalls.push({
            id,
            name: block.name,
            arguments: parseToolCallArguments(block.arguments),
          });
        }
      }
      chatMessages.push({
        role: 'assistant',
        content: text,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
      });
      continue;
    }

    if (msg.role === 'tool') {
      const callId = String(msg.toolCallId);
      const toolName = toolCallNameById.get(callId) || 'tool';
      const output = flattenTextBlocks(msg.content);
      chatMessages.push({
        role: 'tool',
        name: toolName,
        toolCallId: callId,
        content: output || (msg.isError ? '(error with no output)' : '(no output)'),
      });
      continue;
    }

    // User role (may include legacy dsh 0.0.1 inline tool-result blocks)
    const toolResultBlocks = msg.content.filter(
      (block): block is Extract<ContentBlock, { type: 'tool-result' }> =>
        block.type === 'tool-result',
    );
    const userText = flattenTextBlocks(msg.content);

    if (userText.trim() || toolResultBlocks.length === 0) {
      chatMessages.push({
        role: 'user',
        content: userText,
      });
    }

    for (const block of toolResultBlocks) {
      const callId = String(block.toolCallId);
      const toolName = toolCallNameById.get(callId) || 'tool';
      const output = flattenTextBlocks(block.content);
      chatMessages.push({
        role: 'tool',
        name: toolName,
        toolCallId: callId,
        content: output || (block.isError ? '(error with no output)' : '(no output)'),
      });
    }
  }

  return {
    systemPrompt: systemParts.join('\n\n'),
    chatMessages,
  };
}

/**
 * Formats the system preamble and grouped user/tool turns for `agy acp`.
 */
export function buildAgyPromptParts(
  messages: readonly NormalizedChatMessage[],
  systemPrompt: string,
  tools: readonly ToolSchema[],
  toolPolicy: 'allow' | 'deny' = 'deny',
): { preamble: string; turns: string[] } {
  const sections: string[] = [];
  const trimmedSystem = (systemPrompt || '').trim();
  if (trimmedSystem) {
    sections.push(trimmedSystem);
  }

  let effectiveTools: readonly ToolSchema[];
  if (toolPolicy === 'allow') {
    effectiveTools = tools.filter((t) => !AGY_BUILTIN_OVERLAP_TOOLS.has(t.name));
  } else {
    if (tools.length > 0) {
      sections.push(
        '## Operating mode\n' +
          'Do NOT invoke built-in native tools directly. Instead, emit a text tool invocation line using the exact format `Calling tool \\`<name>\\` with arguments: {...}` for the functions listed under `## Available functions`.',
      );
    } else {
      sections.push(
        '## Operating mode\n' +
          'Respond in plain text conversation only without calling any tools.',
      );
    }
    effectiveTools = tools;
  }

  if (effectiveTools.length > 0) {
    const toolBlocks = effectiveTools.map((t) => {
      const schema = JSON.stringify(t.parameters);
      return `### ${t.name}\n${t.description}\nParameters: ${schema}`;
    });
    sections.push(
      '## Available functions\n' +
        'To call one of these functions, output:\n' +
        'Calling tool `<name>` with arguments: {"key": "value"}\n\n' +
        toolBlocks.join('\n\n'),
    );
  }

  const preamble = sections.join('\n\n');

  const turns: string[] = [];
  let pendingParts: string[] = [];

  const flushPending = (): void => {
    if (pendingParts.length === 0) return;
    const combined = pendingParts.join('\n\n');
    if (combined.trim()) {
      turns.push(combined);
    }
    pendingParts = [];
  };

  for (const msg of messages) {
    if (msg.role === 'user') {
      if (msg.content.trim()) {
        pendingParts.push(msg.content);
      }
    } else if (msg.role === 'tool') {
      pendingParts.push(`[tool \`${msg.name || 'tool'}\` returned]\n${msg.content}`);
    } else if (msg.role === 'assistant') {
      flushPending();
    }
  }
  flushPending();

  return { preamble, turns };
}

/**
 * Prepends earlier conversation history when starting a fresh `agy acp` process
 * mid-conversation (or when history exists prior to the trailing user/tool block).
 */
export function buildAgyCompositePrompt(
  messages: readonly NormalizedChatMessage[],
  lastTurn: string,
): string {
  let trailingBlockStart = messages.length;
  while (
    trailingBlockStart > 0 &&
    (messages[trailingBlockStart - 1]!.role === 'user' ||
      messages[trailingBlockStart - 1]!.role === 'tool')
  ) {
    trailingBlockStart--;
  }

  if (trailingBlockStart === messages.length) {
    return lastTurn;
  }

  const priorMessages = messages.slice(0, trailingBlockStart);
  const historyLines: string[] = [];

  for (const msg of priorMessages) {
    if (msg.role === 'user') {
      if (msg.content.trim()) {
        historyLines.push(`User: ${msg.content}`);
      }
    } else if (msg.role === 'assistant') {
      for (const tc of msg.toolCalls || []) {
        historyLines.push(
          `Assistant: Calling tool \`${tc.name}\` with arguments: ${JSON.stringify(tc.arguments || {})}`,
        );
      }
      if (msg.content.trim()) {
        historyLines.push(`Assistant: ${msg.content}`);
      }
    } else if (msg.role === 'tool') {
      historyLines.push(`Tool \`${msg.name || 'tool'}\` returned: ${msg.content}`);
    }
  }

  if (historyLines.length > 0) {
    return `## Earlier Conversation History\n${historyLines.join('\n\n')}\n\n## Current Request\n${lastTurn}`;
  }

  return lastTurn;
}

/**
 * Builds a deterministic 24-char SHA-256 hex session key for pooling warm `agy acp` sessions.
 */
export function buildAgySessionKey(options: {
  sessionId?: string;
  purpose?: string;
  workspaceRoot?: string;
  systemPrompt?: string;
  messages?: readonly NormalizedChatMessage[];
}): string {
  const workspace = options.workspaceRoot || '';
  const purposePart = options.purpose ? `\0purpose:${options.purpose}` : '';
  let rawKey: string;

  if (options.sessionId) {
    rawKey = `conv:${options.sessionId}${purposePart}\0workspace:${workspace}`;
  } else {
    const firstUserMsg = (options.messages || []).find((m) => m.role === 'user');
    const firstUserMsgContent = firstUserMsg?.content ?? '';
    rawKey = `${options.systemPrompt || ''}${purposePart}\0workspace:${workspace}\0first:${firstUserMsgContent}`;
  }

  return crypto.createHash('sha256').update(rawKey).digest('hex').slice(0, 24);
}

/**
 * Extracts text-formatted tool calls (`Calling tool <name> with arguments: {...}`)
 * along with their exact character offsets using balanced brace counting.
 */
export function extractTextToolCalls(text: string): ExtractedTextToolCall[] {
  const results: ExtractedTextToolCall[] = [];
  if (!text || !/calling tool\s+/i.test(text)) {
    return results;
  }

  const pattern = new RegExp(TOOL_CALL_HEADER_PATTERN.source, 'gi');
  let match: RegExpExecArray | null;
  const timestamp = Date.now();

  while ((match = pattern.exec(text)) !== null) {
    const toolName = match[1]?.trim();
    const jsonStart = pattern.lastIndex;
    if (!toolName || jsonStart >= text.length || text[jsonStart] !== '{') {
      continue;
    }

    let depth = 0;
    let inString = false;
    let escape = false;
    let jsonEnd = -1;

    for (let i = jsonStart; i < text.length; i++) {
      const ch = text[i]!;
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === '\\' && inString) {
        escape = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (!inString) {
        if (ch === '{') {
          depth++;
        } else if (ch === '}') {
          depth--;
          if (depth === 0) {
            jsonEnd = i + 1;
            break;
          }
        }
      }
    }

    let parsedArgs: Record<string, unknown> | null = null;
    let usedEnd = jsonEnd;

    if (jsonEnd !== -1) {
      parsedArgs = tryParseJsonObject(text.slice(jsonStart, jsonEnd));
    } else if (depth > 0) {
      const rawJson = text.slice(jsonStart);
      parsedArgs = tryParseJsonObject(rawJson);
      if (!parsedArgs) {
        const suffixes = ['"}', '"\n}', '}', '"}}', '}}'];
        for (const suffix of suffixes) {
          parsedArgs = tryParseJsonObject(rawJson + suffix);
          if (parsedArgs) {
            usedEnd = text.length;
            break;
          }
        }
      } else {
        usedEnd = text.length;
      }
    }

    if (parsedArgs && typeof parsedArgs === 'object') {
      const endIndex = usedEnd !== -1 ? usedEnd : jsonStart;
      results.push({
        id: `ag_call_text_${timestamp}_${results.length}`,
        name: toolName,
        arguments: parsedArgs,
        startIndex: match.index,
        endIndex,
      });
      if (usedEnd !== -1) {
        pattern.lastIndex = usedEnd;
      }
    }
  }

  return results;
}

/**
 * Strips extracted `Calling tool <name> with arguments: {...}` spans from visible assistant text.
 */
export function stripExtractedToolCallsFromText(
  text: string,
  extracted: readonly ExtractedTextToolCall[] = extractTextToolCalls(text),
): string {
  if (!text || extracted.length === 0) {
    return text;
  }

  let output = '';
  let cursor = 0;
  for (const call of extracted) {
    if (call.startIndex > cursor) {
      output += text.slice(cursor, call.startIndex);
    }
    cursor = Math.max(cursor, call.endIndex);
  }
  if (cursor < text.length) {
    output += text.slice(cursor);
  }

  return output.replace(/\n{3,}/g, '\n\n').trimEnd();
}

/**
 * Computes the length of the longest suffix of `text` that is a prefix of `TOOL_CALL_TRIGGER`.
 */
function trailingTriggerPrefixLength(text: string): number {
  const lower = text.toLowerCase();
  const maxLen = Math.min(lower.length, TOOL_CALL_TRIGGER.length);
  for (let len = maxLen; len > 0; len--) {
    if (lower.endsWith(TOOL_CALL_TRIGGER.slice(0, len))) {
      return len;
    }
  }
  return 0;
}

/**
 * Incrementally filters out `Calling tool <name> with arguments: {...}` spans during streaming
 * while emitting prose deltas with minimal latency.
 */
export class ToolCallStreamFilter {
  private buffer = '';

  /**
   * Appends a newly received token chunk and returns any safe prose text ready to emit immediately.
   */
  public push(chunk: string): string {
    if (!chunk) return '';
    this.buffer += chunk;

    let emitted = '';
    while (this.buffer.length > 0) {
      const match = /calling tool/i.exec(this.buffer);
      if (!match) {
        const holdLen = trailingTriggerPrefixLength(this.buffer);
        const safeLen = this.buffer.length - holdLen;
        if (safeLen > 0) {
          emitted += this.buffer.slice(0, safeLen);
          this.buffer = this.buffer.slice(safeLen);
        }
        break;
      }

      // Emit everything strictly before the potential "Calling tool" marker
      if (match.index > 0) {
        emitted += this.buffer.slice(0, match.index);
        this.buffer = this.buffer.slice(match.index);
      }

      // Check if we have a complete tool call in buffer
      const extracted = extractTextToolCalls(this.buffer);
      if (extracted.length > 0 && extracted[0]!.startIndex === 0) {
        this.buffer = this.buffer.slice(extracted[0]!.endIndex);
        // Strip a single separating newline immediately following a tool call
        if (this.buffer.startsWith('\r\n')) {
          this.buffer = this.buffer.slice(2);
        } else if (this.buffer.startsWith('\n')) {
          this.buffer = this.buffer.slice(1);
        }
        continue;
      }

      // Check if the buffer still could become a valid `Calling tool <name> with arguments: {` header
      const headerMatch = /^Calling tool [`']?[a-zA-Z0-9_-]+[`']?\s+with arguments:\s*\{/i.exec(
        this.buffer,
      );
      if (headerMatch) {
        // Inside an incomplete JSON object; wait for closing brace
        break;
      }

      // If buffer already diverged past the header syntax (e.g. "Calling tool failed"), flush past the trigger
      const looksLikeIncompleteHeader =
        /^Calling tool(?:\s+(?:[`']?[a-zA-Z0-9_-]*(?:[`']?(?:\s+(?:w(?:i(?:t(?:h(?:\s+(?:a(?:r(?:g(?:u(?:m(?:e(?:n(?:t(?:s(?::\s*)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?$/i.test(
          this.buffer,
        );
      if (looksLikeIncompleteHeader) {
        break;
      }

      // Not a tool call header — release the "Calling tool" prefix and continue scanning
      emitted += this.buffer.slice(0, match[0].length);
      this.buffer = this.buffer.slice(match[0].length);
    }

    return emitted;
  }

  /**
   * Flushes any buffered tail at the end of a turn, stripping any valid/recoverable tool calls.
   */
  public flush(): string {
    if (!this.buffer) return '';
    const remaining = stripExtractedToolCallsFromText(this.buffer);
    this.buffer = '';
    return remaining;
  }
}
