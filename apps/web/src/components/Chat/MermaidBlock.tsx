import React, { memo, useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, Check, Code2, Copy, Download, Eye } from 'lucide-react';
import { useAgentStore } from '../../store/useAgentStore.js';

export interface MermaidBlockProps {
  code: string;
}

export const MermaidBlock: React.FC<MermaidBlockProps> = memo(({ code }) => {
  const theme = useAgentStore((s) => s.theme);
  const isDark = theme === 'dark' || theme === 'charcoal';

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
        const mermaidMod = await import('mermaid');
        if (isCancelled) return;

        const mermaid = mermaidMod.default;
        mermaid.initialize({
          startOnLoad: false,
          theme: isDark ? 'dark' : 'default',
          securityLevel: 'strict',
        });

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
                title="縮小 (-25%)"
                className="px-1.5 py-0.5 rounded-md text-ag-textSecondary hover:text-ag-textPrimary hover:bg-ag-sidebar disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
              >
                -
              </button>
              <button
                type="button"
                onClick={() => setZoom(100)}
                title="重設縮放 (100%)"
                className="px-1.5 py-0.5 rounded-md font-mono text-[10.5px] text-ag-textPrimary hover:bg-ag-sidebar cursor-pointer transition-colors"
              >
                {zoom}%
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(200, z + 25))}
                disabled={zoom >= 200}
                title="放大 (+25%)"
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
            title={showSource ? '切換至圖表檢視' : '切換至原始碼檢視'}
          >
            {showSource ? (
              <>
                <Eye className="h-3 w-3 text-ag-textMuted" />
                <span>圖表</span>
              </>
            ) : (
              <>
                <Code2 className="h-3 w-3 text-ag-textMuted" />
                <span>原始碼</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center space-x-1.5 px-2.5 py-1 rounded-lg text-[10.5px] text-ag-textSecondary hover:text-ag-textPrimary hover:bg-ag-panel transition-all cursor-pointer border border-transparent hover:border-ag-border shadow-xs"
            title="複製 Mermaid 語法"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-emerald-600" />
                <span className="text-emerald-600 font-medium">已複製</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3 text-ag-textMuted" />
                <span>複製</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownloadSvg}
            disabled={!svg || renderError}
            className="flex items-center space-x-1 px-2.5 py-1 rounded-lg text-[10.5px] text-ag-textSecondary hover:text-ag-textPrimary hover:bg-ag-panel transition-all cursor-pointer border border-transparent hover:border-ag-border shadow-xs disabled:opacity-40 disabled:cursor-not-allowed"
            title="下載 SVG 圖檔"
          >
            <Download className="h-3 w-3 text-ag-textMuted" />
            <span>下載 SVG</span>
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
          <span>無法渲染 Mermaid 圖表，已切換顯示原始碼</span>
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
              載入 Mermaid 圖表中...
            </div>
          )}
        </div>
      )}
    </div>
  );
});

MermaidBlock.displayName = 'MermaidBlock';
