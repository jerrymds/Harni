import React from 'react';
import { AlertCircle, Code2 } from 'lucide-react';
import { useI18n } from '../../../i18n/useI18n.js';

interface McpRawEditorProps {
  mcpConfig: string;
  mcpJsonError: string | null;
  onConfigChange: (config: string) => void;
  onErrorChange: (error: string | null) => void;
}

export const McpRawEditor: React.FC<McpRawEditorProps> = ({
  mcpConfig,
  mcpJsonError,
  onConfigChange,
  onErrorChange,
}) => {
  const { t } = useI18n();
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <label className="flex items-center space-x-1.5 font-medium text-ag-textPrimary">
          <Code2 className="h-3.5 w-3.5 text-ag-primary" />
          <span>{t('mcp.rawEditor.label')}</span>
        </label>
        {mcpJsonError && (
          <span className="text-[10.5px] text-rose-600 font-mono flex items-center space-x-1 animate-in fade-in">
            <AlertCircle className="h-3 w-3" />
            <span>{mcpJsonError}</span>
          </span>
        )}
      </div>

      <textarea
        rows={12}
        value={mcpConfig}
        onChange={(e) => {
          onConfigChange(e.target.value);
          try {
            JSON.parse(e.target.value);
            onErrorChange(null);
          } catch {
            onErrorChange(t('mcp.manager.invalidJson'));
          }
        }}
        placeholder={t('mcp.rawEditor.placeholder')}
        className="w-full rounded-2xl border border-ag-border bg-ag-panel p-3.5 font-mono text-xs text-ag-textPrimary placeholder-ag-textMuted outline-none focus:border-ag-primary shadow-soft leading-relaxed custom-scrollbar"
      />

      <p className="text-[11px] text-ag-textMuted">
        {t('mcp.rawEditor.hintBefore')}<code className="text-ag-primary font-mono">mcpServers</code>{t('mcp.rawEditor.hintAfter')}
      </p>
    </div>
  );
};
