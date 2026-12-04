import type { ChatMessage, ChatSession } from '@harni/types';

function formatTimestamp(ts?: number): string {
  if (!ts || Number.isNaN(ts)) return '';
  try {
    return new Date(ts).toISOString();
  } catch {
    return '';
  }
}

function formatToolOutput(output: unknown): string {
  if (output === undefined || output === null) return '';
  if (typeof output === 'string') return output;
  try {
    return JSON.stringify(output, null, 2);
  } catch {
    return String(output);
  }
}

function formatMessageMarkdown(msg: ChatMessage): string {
  const timeStr = formatTimestamp(msg.timestamp);
  const timeSuffix = timeStr ? ` _(${timeStr})_` : '';
  const parts: string[] = [];

  if (msg.role === 'user') {
    parts.push(`## 👤 User${timeSuffix}`);
    if (msg.content) {
      parts.push(msg.content);
    }
    if (msg.attachments && msg.attachments.length > 0) {
      const names = msg.attachments.map((a) => `- \`${a.name}\` (${a.type || 'file'})`).join('\n');
      parts.push(`**Attachments:**\n${names}`);
    }
  } else if (msg.role === 'assistant') {
    parts.push(`## 🤖 Assistant${timeSuffix}`);
    if (msg.thinking && msg.thinking.trim()) {
      parts.push(`<details>\n<summary>Thinking</summary>\n\n${msg.thinking.trim()}\n\n</details>`);
    }
    if (msg.content) {
      parts.push(msg.content);
    }
    if (msg.toolCalls && msg.toolCalls.length > 0) {
      const callsSummary = msg.toolCalls
        .map((tc) => `- \`${tc.name}\` (${JSON.stringify(tc.arguments ?? {})})`)
        .join('\n');
      parts.push(`**Tool Calls:**\n${callsSummary}`);
    }
  } else if (msg.role === 'tool') {
    const toolLabel = msg.name || msg.toolCallId || 'tool';
    parts.push(`### 🛠️ Tool: \`${toolLabel}\`${timeSuffix}`);
    if (msg.toolResult?.summary) {
      parts.push(`Summary: ${msg.toolResult.summary}`);
    }
    const rawOutput = msg.toolResult ? formatToolOutput(msg.toolResult.output) : msg.content;
    if (rawOutput) {
      parts.push(`\`\`\`\n${rawOutput}\n\`\`\``);
    }
  } else {
    parts.push(`### ⚙️ System${timeSuffix}`);
    if (msg.content) {
      parts.push(msg.content);
    }
  }

  return parts.join('\n\n');
}

export function exportSessionToMarkdown(session: ChatSession): string {
  const title = (session.title || 'Untitled Conversation').trim();
  const created = formatTimestamp(session.createdAt) || 'N/A';
  const mode = session.mode || 'code';
  const modelDisplay = [session.provider, session.model].filter(Boolean).join(' / ') || 'N/A';
  const messages = Array.isArray(session.messages) ? session.messages : [];

  const headerLines = [
    `# ${title}`,
    '',
    `- **Mode:** ${mode}`,
    `- **Model:** ${modelDisplay}`,
    `- **Created:** ${created}`,
    `- **Messages:** ${messages.length}`,
    '',
    '---',
  ];

  const bodyBlocks = messages.map((msg) => formatMessageMarkdown(msg));

  if (bodyBlocks.length === 0) {
    return `${headerLines.join('\n')}\n\n_No messages yet._\n`;
  }

  return `${headerLines.join('\n')}\n\n${bodyBlocks.join('\n\n---\n\n')}\n`;
}

export function downloadMarkdownFile(filename: string, content: string): void {
  const cleanBase = filename
    .trim()
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\.md$/i, '');
  const safeFilename = `${cleanBase || 'conversation'}.md`;

  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = safeFilename;
  link.style.display = 'none';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }
}
