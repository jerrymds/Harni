import React, { memo, useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, Check, Code2, Copy, Download, Eye } from 'lucide-react';
import { useAgentStore } from '../../store/useAgentStore.js';
import { useI18n } from '../../i18n/useI18n.js';

export interface MermaidBlockProps {
  code: string;
}

let mermaidModulePromise: Promise<typeof import('mermaid')> | null = null;
let initializedMermaidInstance: unknown = null;
let initializedMermaidTheme: 'dark' | 'default' | null = null;

function loadMermaidSingleton(): Promise<typeof import('mermaid')> {
  if (!mermaidModulePromise) {
    mermaidModulePromise = import('mermaid').catch((err) => {
      mermaidModulePromise = null;
      throw err;
    });
  }
  return mermaidModulePromise;
}

export function resetMermaidInitStateForTest(): void {
  mermaidModulePromise = null;
  initializedMermaidInstance = null;
  initializedMermaidTheme = null;
}

export const MermaidBlock: React.FC<MermaidBlockProps> = memo(({ code }) => {
  const theme = useAgentStore((s) => s.theme);
  const isDark = theme === 'dark' || theme === 'charcoal';
  const { t } = useI18n();

  const reactId = useId();
  const safeBaseId = reactId.replace(/[^a-zA-Z0-9]/g, '');
  const renderSeqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [svg, setSvg] = useState<string>('');
  const [renderError, setRenderError] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<'diagram' | 'source'>('diagram');
  const [zoom, setZoom] = useState<number>(100);
  const [copied, setCopied] = useState<boolean>(false);

  const trimmedCode = code.trim();

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!trimmedCode) {
      setSvg('');
      setRenderError(false);
      return;
    }

    let isCancelled = false;
    const renderSeq = ++renderSeqRef.current;
    const uniqueId = `mermaid_${safeBaseId}_${renderSeq}`;

    const renderDiagram = async () => {
      try {
        const mermaidMod = await loadMermaidSingleton();
        if (isCancelled) return;

        const mermaid = mermaidMod.default;
        const targetTheme: 'dark' | 'default' = isDark ? 'dark' : 'default';
        if (
          initializedMermaidInstance !== mermaid ||
          initializedMermaidTheme !== targetTheme
        ) {
          initializedMermaidInstance = mermaid;
          initializedMermaidTheme = targetTheme;
          mermaid.initialize({
            startOnLoad: false,
            theme: targetTheme,
            securityLevel: 'strict',
          });
        }

        const result = await mermaid.render(uniqueId, trimmedCode);
        if (isCancelled) return;

        setSvg(result.svg);
        setRenderError(false);
      } catch {
        if (isCancelled) return;
        setSvg('');
        setRenderError(true);
      }
    };

    void renderDiagram();

    return () => {
      isCancelled = true;
    };
  }, [trimmedCode, isDark, safeBaseId]);

  const showSource = viewMode === 'source' || renderError;

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
  };

  const handleDownloadSvg = () => {
    if (!svg) return;
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'diagram.svg';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div
      data-testid="mermaid-block"
      className="my-3 rounded-2xl overflow-hidden border border-ag-border bg-ag-void shadow-soft"
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 bg-ag-sidebar border-b border-ag-border text-xs font-mono select-none">
        <div className="flex items-center space-x-2 text-ag-primary">
          <Code2 className="h-3.5 w-3.5 text-ag-primary" />
          <span className="font-semibold text-[11px] uppercase tracking-wider">MERMAID</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 font-sans">
          {!showSource && (
            <div className="flex items-center rounded-lg border border-ag-border bg-ag-panel/80 px-1 py-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(50, z - 25))}
                disabled={zoom <= 50}
                title={t('chat.mermaid.zoomOutTitle')}
                className="px-1.5 py-0.5 rounded-md text-ag-textSecondary hover:text-ag-textPrimary hover:bg-ag-sidebar disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
              >
                -
              </button>
              <button
                type="button"
                onClick={() => setZoom(100)}
                title={t('chat.mermaid.resetZoomTitle')}
                className="px-1.5 py-0.5 rounded-md font-mono text-[10.5px] text-ag-textPrimary hover:bg-ag-sidebar cursor-pointer transition-colors"
              >
                {zoom}%
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(200, z + 25))}
                disabled={zoom >= 200}
                title={t('chat.mermaid.zoomInTitle')}
                className="px-1.5 py-0.5 rounded-md text-ag-textSecondary hover:text-ag-textPrimary hover:bg-ag-sidebar disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
              >
                +
              </button>
            </div>
          )}

          <button
            type="button"
            data-testid="mermaid-toggle-view"
            disabled={renderError}
            onClick={() => setViewMode((v) => (v === 'diagram' ? 'source' : 'diagram'))}
            className="flex items-center space-x-1 px-2.5 py-1 rounded-lg text-[10.5px] text-ag-textSecondary hover:text-ag-textPrimary hover:bg-ag-panel transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed border border-transparent hover:border-ag-border shadow-xs"
            title={showSource ? t('chat.mermaid.switchToDiagram') : t('chat.mermaid.switchToSource')}
          >
            {showSource ? (
              <>
                <Eye className="h-3 w-3 text-ag-textMuted" />
                <span>{t('chat.mermaid.diagram')}</span>
              </>
            ) : (
              <>
                <Code2 className="h-3 w-3 text-ag-textMuted" />
                <span>{t('chat.mermaid.source')}</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center space-x-1.5 px-2.5 py-1 rounded-lg text-[10.5px] text-ag-textSecondary hover:text-ag-textPrimary hover:bg-ag-panel transition-all cursor-pointer border border-transparent hover:border-ag-border shadow-xs"
            title={t('chat.mermaid.copyTitle')}
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-emerald-600" />
                <span className="text-emerald-600 font-medium">{t('chat.mermaid.copied')}</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3 text-ag-textMuted" />
                <span>{t('chat.mermaid.copy')}</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownloadSvg}
            disabled={!svg || renderError}
            className="flex items-center space-x-1 px-2.5 py-1 rounded-lg text-[10.5px] text-ag-textSecondary hover:text-ag-textPrimary hover:bg-ag-panel transition-all cursor-pointer border border-transparent hover:border-ag-border shadow-xs disabled:opacity-40 disabled:cursor-not-allowed"
            title={t('chat.mermaid.downloadTitle')}
          >
            <Download className="h-3 w-3 text-ag-textMuted" />
            <span>{t('chat.mermaid.downloadSvg')}</span>
          </button>
        </div>
      </div>

      {/* Warning banner on render error */}
      {renderError && (
        <div
          data-testid="mermaid-error-banner"
          className="flex items-center space-x-2 px-3.5 py-2 bg-amber-500/10 border-b border-amber-500/25 text-amber-700 dark:text-amber-300 text-xs"
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{t('chat.mermaid.renderError')}</span>
        </div>
      )}

      {/* Body */}
      {showSource ? (
        <pre className="p-4 overflow-x-auto text-[12.5px] font-mono text-ag-textPrimary leading-relaxed bg-ag-void/60 m-0 border-none select-text">
          <code>{code}</code>
        </pre>
      ) : (
        <div
          data-testid="mermaid-diagram-scroll"
          className="p-4 overflow-auto bg-ag-panel/40 max-h-[600px]"
        >
          {svg ? (
            <div
              data-testid="mermaid-svg-wrapper"
              style={{ transform: `scale(${zoom / 100})`, transformOrigin: 'top left' }}
              className="inline-block min-w-full"
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          ) : (
            <div className="py-6 text-center text-xs text-ag-textMuted font-mono">
              {t('chat.mermaid.loading')}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

MermaidBlock.displayName = 'MermaidBlock';
