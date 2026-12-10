import type { AppLocale, ChatMessage, ChatSession } from '@harni/types';
import { t } from '../i18n/index.js';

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

function formatMessageMarkdown(msg: ChatMessage, locale?: AppLocale): string {
  const timeStr = formatTimestamp(msg.timestamp);
  const timeSuffix = timeStr ? ` _(${timeStr})_` : '';
  const parts: string[] = [];

  if (msg.role === 'user') {
    parts.push(`## 👤 ${t('notifications.export.user', undefined, locale)}${timeSuffix}`);
    if (msg.content) {
      parts.push(msg.content);
    }
    if (msg.attachments && msg.attachments.length > 0) {
      const names = msg.attachments
        .map((a) => `- \`${a.name}\` (${a.type || t('notifications.export.file', undefined, locale)})`)
        .join('\n');
      parts.push(`**${t('notifications.export.attachments', undefined, locale)}:**\n${names}`);
    }
  } else if (msg.role === 'assistant') {
    parts.push(`## 🤖 ${t('notifications.export.assistant', undefined, locale)}${timeSuffix}`);
    if (msg.thinking && msg.thinking.trim()) {
      parts.push(
        `<details>\n<summary>${t('notifications.export.thinking', undefined, locale)}</summary>\n\n${msg.thinking.trim()}\n\n</details>`,
      );
    }
    if (msg.content) {
      parts.push(msg.content);
    }
    if (msg.toolCalls && msg.toolCalls.length > 0) {
      const callsSummary = msg.toolCalls
        .map((tc) => `- \`${tc.name}\` (${JSON.stringify(tc.arguments ?? {})})`)
        .join('\n');
      parts.push(`**${t('notifications.export.toolCalls', undefined, locale)}:**\n${callsSummary}`);
    }
  } else if (msg.role === 'tool') {
    const toolLabel = msg.name || msg.toolCallId || 'tool';
    parts.push(`### 🛠️ ${t('notifications.export.tool', undefined, locale)}: \`${toolLabel}\`${timeSuffix}`);
    if (msg.toolResult?.summary) {
      parts.push(`${t('notifications.export.summary', undefined, locale)}: ${msg.toolResult.summary}`);
    }
    const rawOutput = msg.toolResult ? formatToolOutput(msg.toolResult.output) : msg.content;
    if (rawOutput) {
      parts.push(`\`\`\`\n${rawOutput}\n\`\`\``);
    }
  } else {
    parts.push(`### ⚙️ ${t('notifications.export.system', undefined, locale)}${timeSuffix}`);
    if (msg.content) {
      parts.push(msg.content);
    }
  }

  return parts.join('\n\n');
}

export function exportSessionToMarkdown(session: ChatSession, locale?: AppLocale): string {
  const title = (session.title || t('notifications.export.untitledConversation', undefined, locale)).trim();
  const na = t('notifications.export.na', undefined, locale);
  const created = formatTimestamp(session.createdAt) || na;
  const mode = session.mode || 'code';
  const modelDisplay = [session.provider, session.model].filter(Boolean).join(' / ') || na;
  const messages = Array.isArray(session.messages) ? session.messages : [];

  const headerLines = [
    `# ${title}`,
    '',
    `- **${t('notifications.export.mode', undefined, locale)}:** ${mode}`,
    `- **${t('notifications.export.model', undefined, locale)}:** ${modelDisplay}`,
    `- **${t('notifications.export.created', undefined, locale)}:** ${created}`,
    `- **${t('notifications.export.messages', undefined, locale)}:** ${messages.length}`,
    '',
    '---',
  ];

  const bodyBlocks = messages.map((msg) => formatMessageMarkdown(msg, locale));

  if (bodyBlocks.length === 0) {
    return `${headerLines.join('\n')}\n\n_${t('notifications.export.noMessages', undefined, locale)}_\n`;
  }

  return `${headerLines.join('\n')}\n\n${bodyBlocks.join('\n\n---\n\n')}\n`;
}

export function downloadMarkdownFile(filename: string, content: string): void {
  const cleanBase = filename
    .trim()
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\.md$/i, '');
  const safeFilename = `${cleanBase || t('notifications.export.defaultFilename')}.md`;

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
