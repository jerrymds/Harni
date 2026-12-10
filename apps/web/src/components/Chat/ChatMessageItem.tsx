import React, { useState, useRef, useEffect, useMemo, memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  Bot,
  Check,
  Clock,
  Code2,
  Copy,
  Edit3,
  FileText,
  GitFork,
  RotateCcw,
  User,
  X,
} from 'lucide-react';

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
import type { ChatMessage, CheckpointInfo } from '@harni/types';
import { ThinkingAccordion } from './ThinkingAccordion.js';
import { ToolAccordion } from './ToolAccordion.js';
import { MermaidBlock } from './MermaidBlock.js';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';
import { safeUrlTransform } from '../../utils/url.js';
import { useI18n } from '../../i18n/useI18n.js';

export function isInternalWakeupMessage(msg?: ChatMessage): boolean {
  if (!msg) return false;
  return (
    Boolean(msg.id?.startsWith('msg_wakeup_')) ||
    Boolean(msg.content?.startsWith('[SYSTEM_NOTIFICATION — Reactive Wakeup]'))
  );
}

export function resolveDefaultCheckpointId(
  sessionCheckpoints: CheckpointInfo[],
  msgTimestamp: number,
): string {
  if (sessionCheckpoints.length === 0) return '';
  const afterOrAt = sessionCheckpoints
    .filter((c) => c.createdAt >= msgTimestamp)
    .sort((a, b) => a.createdAt - b.createdAt);
  if (afterOrAt[0]) {
    return afterOrAt[0].id;
  }
  const latest = [...sessionCheckpoints].sort((a, b) => b.createdAt - a.createdAt)[0];
  return latest?.id || '';
}

export { safeUrlTransform };

export function isFileLink(href: string): boolean {
  if (!href || href.startsWith('#')) return false;
  if (href.startsWith('file://')) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(href)) return true;
  if (!href.startsWith('http://') && !href.startsWith('https://') && !href.startsWith('mailto:')) {
    return true;
  }
  return false;
}

export function cleanFilePath(href: string): string {
  let p = href.split('#')[0] || '';
  try {
    p = decodeURIComponent(p);
  } catch {
    // ignore decode errors if malformed
  }

  if (p.startsWith('file://')) {
    p = p.replace(/^file:\/\//, '');
    // If Windows path like /C:/foo or /c:/foo
    if (/^\/[a-zA-Z]:[\\/]/.test(p)) {
      p = p.slice(1);
    }
  } else if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(p)) {
    p = p.replace(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i, '');
    if (/^\/[a-zA-Z]:[\\/]/.test(p)) {
      p = p.slice(1);
    }
  }

  return p;
}

export const MarkdownCode: Components['code'] = memo(({ className, children, ...props }) => {
  const match = /language-(\w+)/.exec(className || '');
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { t } = useI18n();

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const codeContent =
    typeof children === 'string'
      ? children
      : Array.isArray(children)
        ? children.map((c) => (typeof c === 'string' ? c : '')).join('')
        : String(children ?? '');

  const isBlock = Boolean(match || codeContent.includes('\n'));

  if (isBlock) {
    const lang = match ? match[1] : 'code';
    if (lang.toLowerCase() === 'mermaid') {
      return <MermaidBlock code={codeContent.replace(/\n$/, '')} />;
    }
    return (
      <div className="my-3 rounded-2xl overflow-hidden border border-ag-border bg-ag-void shadow-soft">
        <div className="flex items-center justify-between px-3.5 py-2 bg-ag-sidebar border-b border-ag-border text-xs font-mono select-none">
          <div className="flex items-center space-x-2 text-ag-primary">
            <Code2 className="h-3.5 w-3.5 text-ag-primary" />
            <span className="font-semibold text-[11px] uppercase tracking-wider">{lang}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(codeContent.replace(/\n$/, ''));
              setCopied(true);
              if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
              copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
            }}
            className="flex items-center space-x-1.5 px-2.5 py-1 rounded-lg text-[10.5px] font-sans text-ag-textSecondary hover:text-ag-textPrimary hover:bg-ag-panel transition-all cursor-pointer border border-transparent hover:border-ag-border shadow-xs"
            title={t('chat.message.copyCodeTitle')}
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-emerald-600" />
                <span className="text-emerald-600 font-medium">{t('chat.message.copied')}</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3 text-ag-textMuted" />
                <span>{t('chat.message.copy')}</span>
              </>
            )}
          </button>
        </div>
        <pre className="p-4 overflow-x-auto text-[12.5px] font-mono text-ag-textPrimary leading-relaxed bg-ag-void/60 m-0 border-none">
          <code>{children}</code>
        </pre>
      </div>
    );
  }

  return (
    <code
      className="rounded-md bg-ag-primaryLight border border-ag-primary/25 px-1.5 py-0.5 text-[11.5px] font-mono text-ag-primary font-semibold inline-block my-0.5 align-baseline select-text"
      {...props}
    >
      {children}
    </code>
  );
});

export const CopyMessageButton: React.FC<{ content: string }> = memo(({ content }) => {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { t } = useI18n();

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard.writeText(content);
        setCopied(true);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
      }}
      className="flex items-center space-x-1 text-[10.5px] text-ag-textMuted hover:text-ag-textPrimary transition-colors cursor-pointer px-1.5 py-0.5 rounded-md hover:bg-ag-sidebar/60 border border-transparent hover:border-ag-border"
      title={t('chat.message.copyMessageTitle')}
    >
      {copied ? (
        <>
          <Check className="h-3 w-3 text-emerald-600" />
          <span className="text-emerald-600 font-medium">{t('chat.message.copied')}</span>
        </>
      ) : (
        <>
          <Copy className="h-3 w-3" />
          <span>{t('chat.message.copy')}</span>
        </>
      )}
    </button>
  );
});

const markdownComponents: Components = {
  pre: ({ children }) => <>{children}</>,
  code: MarkdownCode,
  table: ({ children }) => (
    <div className="overflow-x-auto my-3 rounded-xl border border-ag-border shadow-xs select-text">
      <table className="min-w-full text-xs divide-y divide-ag-border select-text">{children}</table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-ag-sidebar font-semibold text-ag-textPrimary select-text">{children}</thead>
  ),
  th: ({ children }) => (
    <th className="px-3 py-2 text-left border-r last:border-r-0 border-ag-border select-text">{children}</th>
  ),
  td: ({ children }) => (
    <td className="px-3 py-2 border-t border-r last:border-r-0 border-ag-border text-ag-textPrimary select-text">{children}</td>
  ),
  a: ({ href, children }) => {
    if (!href) {
      return <>{children}</>;
    }

    if (isFileLink(href)) {
      return (
        <a
          href={href}
          onClick={(e) => {
            e.preventDefault();
            const clean = cleanFilePath(href);
            if (clean) {
              const store = useAgentStore.getState();
              store.openFile(clean);
              store.setDocumentViewerOpen(true);
            }
          }}
          className="text-ag-primary hover:underline font-medium select-text cursor-pointer"
        >
          {children}
        </a>
      );
    }

    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-ag-primary hover:underline font-medium select-text"
      >
        {children}
      </a>
    );
  },
  ul: ({ children }) => (
    <ul className="list-disc pl-5 my-2 space-y-1 text-ag-textPrimary select-text">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="list-decimal pl-5 my-2 space-y-1 text-ag-textPrimary select-text">{children}</ol>
  ),
  li: ({ children }) => <li className="leading-relaxed select-text">{children}</li>,
  p: ({ children }) => (
    <p className="my-2 leading-relaxed text-ag-textPrimary select-text">{children}</p>
  ),
  blockquote: ({ children }) => (
    <blockquote className="border-l-4 border-ag-primary bg-ag-primaryLight px-4 py-2.5 my-3 rounded-r-xl text-ag-textSecondary italic select-text">
      {children}
    </blockquote>
  ),
};

export interface ChatMessageItemProps {
  msg: ChatMessage;
}

export const RateLimitCard: React.FC<{ msg: ChatMessage }> = memo(({ msg }) => {
  const { t } = useI18n();
  const info = msg.rateLimitInfo;
  const content = msg.content || '';
  const limitType =
    info?.limitType ||
    (content.includes('TPM')
      ? 'TPM'
      : content.includes('RPM')
        ? 'RPM'
        : content.includes('RPD')
          ? 'RPD'
          : content.includes('5 小時') || content.includes('5 hours')
            ? 'QUOTA'
            : 'RATE_LIMIT');

  const retryAfter =
    info?.retryAfter ||
    content.match(/(?:建議等待時間[：:\s]+|請等待約\s*\*\*?)([0-9a-zA-Z一-龥]+)/i)?.[1];

  const limitBadgeLabel =
    limitType === 'TPM'
      ? t('chat.message.rateLimit.tpm')
      : limitType === 'RPM'
        ? t('chat.message.rateLimit.rpm')
        : limitType === 'RPD'
          ? t('chat.message.rateLimit.rpd')
          : limitType === 'QUOTA'
            ? t('chat.message.rateLimit.quota')
            : t('chat.message.rateLimit.generic');

  return (
    <div
      data-testid="rate-limit-card"
      className="w-full rounded-2xl rounded-tl-xs border border-amber-500/40 bg-gradient-to-b from-amber-500/10 via-amber-500/5 to-transparent p-5 text-ag-textPrimary shadow-soft leading-relaxed font-sans text-sm select-text"
    >
      {/* Rate Limit Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3.5 mb-3.5 border-b border-amber-500/20">
        <div className="flex items-center space-x-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500/20 text-amber-600 dark:text-amber-400">
            <AlertTriangle className="h-4 w-4" />
          </div>
          <div>
            <div className="font-semibold text-xs text-amber-800 dark:text-amber-300">
              {t('chat.message.rateLimit.title')}
            </div>
            <div className="text-[11px] text-ag-textMuted">
              {info?.model
                ? t('chat.message.rateLimit.modelLabel', { model: info.model })
                : t('chat.message.rateLimit.modelService')}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10.5px] font-mono font-medium bg-rose-500/15 text-rose-700 dark:text-rose-400 border border-rose-500/25">
            HTTP 429
          </span>
          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10.5px] font-medium bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/25">
            {limitBadgeLabel}
          </span>
          {retryAfter && (
            <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md text-[10.5px] font-mono font-medium bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/25">
              <Clock className="h-3 w-3" />
              <span>{t('chat.message.rateLimit.retryAfter', { retryAfter })}</span>
            </span>
          )}
        </div>
      </div>

      {/* Markdown Body */}
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={markdownComponents}
        urlTransform={safeUrlTransform}
      >
        {msg.content}
      </ReactMarkdown>
    </div>
  );
});

RateLimitCard.displayName = 'RateLimitCard';

export const ChatMessageItem: React.FC<ChatMessageItemProps> = memo(({ msg }) => {
  const { t } = useI18n();
  const [selectedPreviewImage, setSelectedPreviewImage] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [draftText, setDraftText] = useState(msg.content || '');
  const [rollbackEnabled, setRollbackEnabled] = useState(false);
  const [selectedCheckpointId, setSelectedCheckpointId] = useState('');
  const [isSubmittingEdit, setIsSubmittingEdit] = useState(false);

  const {
    status,
    currentSessionId,
    checkpoints,
    editAndResendFromMessage,
    forkSessionFromMessage,
  } = useAgentStore(
    useShallow((s) => ({
      status: s.status,
      currentSessionId: s.currentSessionId,
      checkpoints: s.checkpoints,
      editAndResendFromMessage: s.editAndResendFromMessage,
      forkSessionFromMessage: s.forkSessionFromMessage,
    })),
  );

  const isBusy =
    status === 'thinking' ||
    status === 'executing_tool' ||
    status === 'streaming' ||
    status === 'testing';
  const isWakeup = isInternalWakeupMessage(msg);

  const sessionCheckpoints = useMemo(
    () =>
      [...(checkpoints || [])]
        .filter((c) => c.sessionId === currentSessionId)
        .sort((a, b) => b.createdAt - a.createdAt),
    [checkpoints, currentSessionId],
  );

  const handleToggleEdit = () => {
    if (isEditing) {
      setIsEditing(false);
      return;
    }
    setDraftText(msg.content || '');
    setRollbackEnabled(false);
    setSelectedCheckpointId(resolveDefaultCheckpointId(sessionCheckpoints, msg.timestamp));
    setIsEditing(true);
  };

  const handleSaveAndResend = async () => {
    const trimmed = draftText.trim();
    if (!trimmed || isBusy || isSubmittingEdit) return;
    setIsSubmittingEdit(true);
    try {
      await editAndResendFromMessage(
        msg.id,
        trimmed,
        rollbackEnabled && selectedCheckpointId
          ? { rollbackCheckpointId: selectedCheckpointId }
          : undefined,
      );
      setIsEditing(false);
    } finally {
      setIsSubmittingEdit(false);
    }
  };

  useEffect(() => {
    if (!selectedPreviewImage) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedPreviewImage(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedPreviewImage]);

  const isRateLimit = Boolean(
    msg.rateLimitInfo?.isRateLimit ||
      (!msg.content?.startsWith('Calling tool') &&
        !msg.toolCalls?.length &&
        (msg.content?.includes('觸發 API 頻率限制') ||
          msg.content?.includes('Rate Limit / HTTP 429') ||
          msg.content?.includes('Rate Limit 429]'))),
  );

  return (
    <div className="space-y-2">
      {/* User Prompt */}
      {msg.role === 'user' && (msg.content || (msg.attachments && msg.attachments.length > 0)) && (
        <div className="flex flex-col items-end group">
          <div className="flex items-center space-x-2 text-[11px] text-ag-textMuted mb-1 font-mono select-none">
            <div className="flex items-center space-x-1.5">
              <User className="h-3 w-3 text-ag-primary" />
              <span>{t('chat.message.you')}</span>
            </div>
            {msg.content && <CopyMessageButton content={msg.content} />}
            {!isWakeup && (
              <div className="flex items-center space-x-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100 transition-opacity font-sans">
                <button
                  type="button"
                  data-testid="edit-resend-btn"
                  disabled={isBusy}
                  onClick={handleToggleEdit}
                  className="flex items-center space-x-1 text-[10.5px] text-ag-textMuted hover:text-ag-textPrimary transition-colors cursor-pointer px-1.5 py-0.5 rounded-md hover:bg-ag-sidebar/60 border border-transparent hover:border-ag-border disabled:opacity-40 disabled:cursor-not-allowed"
                  title={t('chat.message.editResendTitle')}
                >
                  <Edit3 className="h-3 w-3" />
                  <span>{t('chat.message.editResend')}</span>
                </button>
                <button
                  type="button"
                  data-testid="fork-session-btn"
                  disabled={isBusy}
                  onClick={() => forkSessionFromMessage(msg.id)}
                  className="flex items-center space-x-1 text-[10.5px] text-ag-textMuted hover:text-ag-textPrimary transition-colors cursor-pointer px-1.5 py-0.5 rounded-md hover:bg-ag-sidebar/60 border border-transparent hover:border-ag-border disabled:opacity-40 disabled:cursor-not-allowed"
                  title={t('chat.message.forkSessionTitle')}
                >
                  <GitFork className="h-3 w-3" />
                  <span>{t('chat.message.forkSession')}</span>
                </button>
              </div>
            )}
          </div>

          <div className={`flex flex-col items-end space-y-2 max-w-[85%] ${isEditing ? 'w-full' : ''}`}>
            {/* User message attachments (images & files) */}
            {msg.attachments && msg.attachments.length > 0 && (
              <div className="flex flex-wrap justify-end gap-2">
                {msg.attachments.map((att) => {
                  if (att.type.startsWith('image/') && att.dataUrl) {
                    return (
                      <div
                        key={att.id}
                        onClick={() => setSelectedPreviewImage(att.dataUrl!)}
                        className="relative group cursor-pointer overflow-hidden rounded-xl border border-ag-border bg-ag-void shadow-soft hover:ring-2 hover:ring-ag-primary/50 transition-all max-w-[240px] max-h-[180px]"
                        title={t('chat.message.clickToZoomTitle', { name: att.name })}
                      >
                        <img
                          src={att.dataUrl}
                          alt={att.name}
                          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                        />
                        <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity text-white text-xs font-medium">
                          <span>{t('chat.message.clickToZoom')}</span>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div
                      key={att.id}
                      className="flex items-center space-x-2 rounded-xl border border-ag-border bg-ag-panel px-3 py-2 text-xs shadow-xs text-ag-textPrimary"
                      title={att.name}
                    >
                      <FileText className="h-4 w-4 text-ag-primary shrink-0" />
                      <div className="flex flex-col max-w-[160px]">
                        <span className="font-medium truncate">{att.name}</span>
                        <span className="text-[10px] text-ag-textMuted font-mono">
                          {formatFileSize(att.size)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* User message text or inline editor */}
            {isEditing ? (
              <div
                data-testid="edit-resend-form"
                className="w-full rounded-2xl border border-ag-primary/40 bg-ag-panel p-3.5 shadow-soft space-y-2.5"
              >
                <textarea
                  data-testid="edit-resend-textarea"
                  aria-label={t('chat.message.editTextareaAria')}
                  value={draftText}
                  onChange={(e) => setDraftText(e.target.value)}
                  rows={3}
                  className="w-full resize-y rounded-xl border border-ag-border bg-ag-bg px-3 py-2 text-sm text-ag-textPrimary placeholder:text-ag-textMuted focus:border-ag-primary focus:outline-none focus:ring-1 focus:ring-ag-primary"
                />

                {sessionCheckpoints.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-ag-textSecondary">
                    <label className="flex items-center space-x-1.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={rollbackEnabled}
                        onChange={(e) => setRollbackEnabled(e.target.checked)}
                        className="rounded border-ag-border text-ag-primary focus:ring-ag-primary cursor-pointer"
                      />
                      <RotateCcw className="h-3 w-3 text-amber-500" />
                      <span>{t('chat.message.rollbackCheckbox')}</span>
                    </label>
                    <select
                      aria-label={t('chat.message.selectCheckpointAria')}
                      data-testid="edit-rollback-select"
                      value={selectedCheckpointId}
                      onChange={(e) => setSelectedCheckpointId(e.target.value)}
                      disabled={!rollbackEnabled}
                      className="max-w-xs rounded-lg border border-ag-border bg-ag-bg px-2 py-1 text-[11px] text-ag-textPrimary focus:border-ag-primary focus:outline-none disabled:opacity-50"
                    >
                      {sessionCheckpoints.map((ckpt) => (
                        <option key={ckpt.id} value={ckpt.id}>
                          {(ckpt.description || t('chat.message.defaultCheckpointDesc')).slice(0, 40)}
                          {ckpt.commitHash ? ` (${ckpt.commitHash.slice(0, 7)})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="flex items-center justify-end space-x-2">
                  <button
                    type="button"
                    onClick={() => setIsEditing(false)}
                    disabled={isSubmittingEdit}
                    className="px-3 py-1 rounded-lg border border-ag-border bg-ag-sidebar/60 text-xs text-ag-textSecondary hover:text-ag-textPrimary hover:bg-ag-sidebar transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {t('chat.message.cancel')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveAndResend()}
                    disabled={!draftText.trim() || isBusy || isSubmittingEdit}
                    className="px-3 py-1 rounded-lg bg-ag-primary text-xs font-medium text-white hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {t('chat.message.saveAndResend')}
                  </button>
                </div>
              </div>
            ) : (
              msg.content && (
                <div className="rounded-2xl rounded-tr-xs bg-ag-primary px-5 py-3 text-sm text-white shadow-soft whitespace-pre-wrap leading-relaxed select-text w-full">
                  {msg.content}
                </div>
              )
            )}
          </div>
        </div>
      )}

      {/* Assistant Response & Thoughts */}
      {msg.role === 'assistant' && (
        <div className="flex flex-col items-start w-full group">
          <div className="flex items-center justify-between w-full mb-1 select-none">
            <div className="flex items-center space-x-1.5 text-[11px] text-ag-primary font-mono font-semibold">
              <Bot className="h-3.5 w-3.5 text-ag-primary" />
              <span>{t('chat.message.assistant')}</span>
            </div>
            {Boolean(msg.content && msg.content.trim().length > 0) && (
              <CopyMessageButton content={msg.content} />
            )}
          </div>

          {msg.thinking && (
            <div className="w-full mb-2">
              <ThinkingAccordion thinking={msg.thinking} />
            </div>
          )}

          {Boolean(msg.content && msg.content.trim().length > 0) &&
            (isRateLimit ? (
              <RateLimitCard msg={msg} />
            ) : (
              <div className="w-full rounded-2xl rounded-tl-xs bg-ag-panel p-5 text-ag-textPrimary border border-ag-border shadow-soft leading-relaxed font-sans text-sm select-text">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={markdownComponents}
                  urlTransform={safeUrlTransform}
                >
                  {msg.content}
                </ReactMarkdown>
              </div>
            ))}
        </div>
      )}

      {/* Tool Execution Result */}
      {msg.role === 'tool' && <ToolAccordion msg={msg} defaultOpen={false} />}

      {/* Lightbox Image Preview Modal */}
      {selectedPreviewImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('chat.message.lightboxAria')}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4 animate-in fade-in duration-150"
          onClick={() => setSelectedPreviewImage(null)}
        >
          <div
            className="relative max-w-4xl max-h-[90vh] overflow-hidden rounded-2xl bg-ag-panel border border-ag-border shadow-2xl p-2"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setSelectedPreviewImage(null)}
              className="absolute top-4 right-4 z-10 flex h-8 w-8 items-center justify-center rounded-full bg-black/60 hover:bg-black text-white transition-all cursor-pointer shadow-lg"
              title={t('chat.message.closePreview')}
              aria-label={t('chat.message.closePreview')}
            >
              <X className="h-4 w-4" />
            </button>
            <img
              src={selectedPreviewImage}
              alt={t('chat.message.previewAlt')}
              className="max-h-[85vh] max-w-full rounded-xl object-contain mx-auto"
            />
          </div>
        </div>
      )}
    </div>
  );
});

ChatMessageItem.displayName = 'ChatMessageItem';
