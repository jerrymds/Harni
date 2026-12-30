import React, { useState, memo } from 'react';
import {
  AlertCircle,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode,
  FolderTree,
  HelpCircle,
  LayoutGrid,
  PanelRightOpen,
  Search,
  Sparkles,
  Terminal,
  Wrench,
} from 'lucide-react';
import type { ChatMessage } from '@harni/types';
import { useI18n } from '../../i18n/useI18n.js';
import { useAgentStore } from '../../store/useAgentStore.js';
import { McpAppHostFrame } from '../McpApps/McpAppHostFrame.js';

interface ToolAccordionProps {
  msg: ChatMessage;
  defaultOpen?: boolean;
}

export const ToolAccordion: React.FC<ToolAccordionProps> = memo(({
  msg,
  defaultOpen = false,
}) => {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [isCopied, setIsCopied] = useState(false);
  const { t } = useI18n();

  const toolResult = msg.toolResult;
  const mcpUi = toolResult?.mcpUi;
  const hasAuxPaneEntrypoint = Boolean(
    mcpUi?.entrypoints?.some((ep) => ep.type === 'aux_pane'),
  );
  const isInlineMcpApp = Boolean(mcpUi && !hasAuxPaneEntrypoint);
  const [showRawForInline, setShowRawForInline] = useState(false);
  const isError = toolResult?.isError;
  const outputStr =
    typeof toolResult?.output === 'string'
      ? toolResult.output
      : JSON.stringify(toolResult?.output ?? '', null, 2);

  const summary =
    toolResult?.summary ||
    (msg.content && msg.content.length > 0
      ? msg.content.slice(0, 45)
      : t('chat.tool.defaultSummary'));

  // Determine friendly tool name & icon
  const getToolInfo = () => {
    if (mcpUi) {
      return {
        label: mcpUi.title || mcpUi.toolName,
        icon: <LayoutGrid className="h-3.5 w-3.5 text-ag-primary" />,
      };
    }
    const toolNameLower = (msg.name || '').toLowerCase();
    const summaryLower = summary.toLowerCase();
    if (summaryLower.includes('ask_question') || summaryLower.includes('使用者已回答') || summaryLower.includes('提問')) {
      return { label: t('chat.tool.labels.askQuestion'), icon: <HelpCircle className="h-3.5 w-3.5 text-ag-primary" /> };
    }
    if (
      toolNameLower.includes('memory_search') ||
      summaryLower.includes('memory_search') ||
      summaryLower.includes('memory item(s)')
    ) {
      return { label: t('chat.tool.labels.memorySearch'), icon: <Brain className="h-3.5 w-3.5 text-ag-primary" /> };
    }
    if (
      toolNameLower.includes('memory_save') ||
      summaryLower.includes('memory_save') ||
      summaryLower.startsWith('memory created') ||
      summaryLower.startsWith('memory updated')
    ) {
      return { label: t('chat.tool.labels.memorySave'), icon: <Brain className="h-3.5 w-3.5 text-emerald-600" /> };
    }
    if (
      toolNameLower.includes('memory_forget') ||
      summaryLower.includes('memory_forget') ||
      summaryLower.startsWith('deleted memory') ||
      summaryLower.includes('explicit id required to delete')
    ) {
      return { label: t('chat.tool.labels.memoryForget'), icon: <Brain className="h-3.5 w-3.5 text-amber-600" /> };
    }
    if (
      toolNameLower.includes('mcp_harni_memory_') ||
      summaryLower.includes('mcp_harni_memory_')
    ) {
      return { label: 'harni_memory', icon: <Brain className="h-3.5 w-3.5 text-ag-primary" /> };
    }
    if (summaryLower.includes('write_file') || summaryLower.includes('write_to_file') || summaryLower.includes('created') || summaryLower.includes('write')) {
      return { label: 'write_file', icon: <FileCode className="h-3.5 w-3.5 text-ag-blue" /> };
    }
    if (summaryLower.includes('edit_file') || summaryLower.includes('replace_file_content') || summaryLower.includes('modified') || summaryLower.includes('replace') || summaryLower.includes('edit')) {
      return { label: 'edit_file', icon: <FileCode className="h-3.5 w-3.5 text-amber-600" /> };
    }
    if (summaryLower.includes('use_skill') || summaryLower.includes('skill')) {
      return { label: 'use_skill', icon: <Sparkles className="h-3.5 w-3.5 text-ag-purple" /> };
    }
    if (summaryLower.includes('run_command') || summaryLower.includes('execute_command') || summaryLower.includes('executed') || summaryLower.includes('command')) {
      return { label: 'run_command', icon: <Terminal className="h-3.5 w-3.5 text-emerald-600" /> };
    }
    if (summaryLower.includes('search_files') || summaryLower.includes('found')) {
      return { label: 'search_files', icon: <Search className="h-3.5 w-3.5 text-ag-purple" /> };
    }
    if (summaryLower.includes('list_files') || summaryLower.includes('list')) {
      return { label: 'list_files', icon: <FolderTree className="h-3.5 w-3.5 text-ag-blue" /> };
    }
    return { label: 'tool_execution', icon: <Wrench className="h-3.5 w-3.5 text-ag-blue" /> };
  };

  const toolInfo = getToolInfo();

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(outputStr);
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 1500);
  };

  return (
    <div className="my-2 rounded-2xl border border-ag-border bg-ag-panel overflow-hidden text-xs font-mono shadow-soft transition-all">
      {/* Clickable Accordion Header */}
      <div className="flex w-full items-center justify-between bg-ag-panel hover:bg-ag-sidebar/50 transition-colors select-none">
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          className="flex flex-1 min-w-0 items-center justify-between px-3.5 py-2.5 text-left cursor-pointer"
        >
          <div className="flex items-center space-x-2.5 min-w-0 pr-2">
            <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-ag-sidebar border border-ag-border">
              {toolInfo.icon}
            </div>
            <span className="font-medium text-ag-textPrimary truncate max-w-[280px]">
              {summary}
            </span>
          </div>

          <div className="flex items-center space-x-2.5 shrink-0">
            {isError ? (
              <span className="flex items-center space-x-1 text-rose-700 text-[10.5px] font-medium bg-rose-50 border border-rose-200 rounded-full px-2 py-0.5">
                <AlertCircle className="h-3 w-3 text-rose-500" />
                <span>{t('chat.accordion.failed')}</span>
              </span>
            ) : (
              <span className="flex items-center space-x-1 text-emerald-800 text-[10.5px] font-medium bg-emerald-50 border border-emerald-200 rounded-full px-2 py-0.5">
                <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                <span>{t('chat.accordion.executed')}</span>
              </span>
            )}

            <div className="flex items-center space-x-1 text-ag-textMuted hover:text-ag-textPrimary">
              <span className="text-[10px] hidden sm:inline">
                {isOpen ? t('chat.accordion.collapse') : t('chat.accordion.expand')}
              </span>
              {isOpen ? (
                <ChevronDown className="h-3.5 w-3.5 text-ag-textMuted" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-ag-textMuted" />
              )}
            </div>
          </div>
        </button>

        {mcpUi && hasAuxPaneEntrypoint && (
          <button
            type="button"
            data-testid="tool-accordion-open-aux-pane"
            onClick={() => {
              const auxEp = mcpUi.entrypoints?.find((ep) => ep.type === 'aux_pane');
              useAgentStore.getState().openAuxMcpApp({
                appId: `${mcpUi.serverName}:${mcpUi.toolName}`,
                serverName: mcpUi.serverName,
                toolName: mcpUi.toolName,
                resourceUri: mcpUi.resourceUri,
                title: auxEp?.title || mcpUi.title || mcpUi.toolName,
                toolInput: mcpUi.toolInput,
                initialToolResult: mcpUi.toolResult,
                autoInvokeEntrypoint: mcpUi.resultTruncated === true,
              });
            }}
            className="mr-3 flex shrink-0 items-center space-x-1 rounded-md border border-ag-border bg-ag-sidebar px-2 py-0.5 text-[10.5px] font-medium text-ag-textSecondary hover:border-ag-primary/50 hover:bg-ag-primaryLight hover:text-ag-primary transition-colors cursor-pointer"
            title={t('mcp.apps.openInSidePane')}
          >
            <PanelRightOpen className="h-3 w-3" />
            <span>{t('mcp.apps.openInSidePane')}</span>
          </button>
        )}
      </div>

      {/* Inline MCP App View */}
      {isInlineMcpApp && mcpUi && (
        <div className="border-t border-ag-border bg-ag-void/40 p-2">
          <div className="mb-1.5 flex justify-end">
            <button
              type="button"
              onClick={() => setShowRawForInline((prev) => !prev)}
              className="rounded-md border border-ag-border bg-ag-panel px-2 py-0.5 text-[10px] font-medium text-ag-textSecondary hover:text-ag-textPrimary hover:bg-ag-sidebar cursor-pointer transition-colors"
            >
              {showRawForInline ? t('mcp.apps.uiPreview') : t('mcp.apps.rawOutput')}
            </button>
          </div>
          {showRawForInline ? (
            <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap text-ag-textPrimary text-[11.5px] leading-relaxed select-text font-mono p-2 custom-scrollbar">
              {outputStr || t('chat.tool.noOutput')}
            </pre>
          ) : (
            <McpAppHostFrame
              serverName={mcpUi.serverName}
              toolName={mcpUi.toolName}
              resourceUri={mcpUi.resourceUri}
              title={mcpUi.title}
              surface="inline"
              toolInput={mcpUi.toolInput}
              initialToolResult={mcpUi.toolResult}
              autoInvokeEntrypoint={false}
            />
          )}
        </div>
      )}

      {/* Collapsible Content Area */}
      {isOpen && (
        <div className="border-t border-ag-border p-3.5 bg-ag-void/80 relative group">
          <div className="absolute right-2.5 top-2.5 opacity-0 group-hover:opacity-100 transition-opacity">
            <button
              onClick={handleCopy}
              className="flex items-center space-x-1 rounded-md border border-ag-border bg-ag-panel px-2 py-1 text-[10px] text-ag-textSecondary hover:text-ag-textPrimary hover:bg-ag-sidebar shadow-soft cursor-pointer transition-colors"
              title={t('chat.tool.copyOutputTitle')}
            >
              {isCopied ? (
                <>
                  <Check className="h-3 w-3 text-emerald-600" />
                  <span className="text-emerald-600 font-medium">{t('chat.tool.copied')}</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3 text-ag-textMuted" />
                  <span>{t('chat.tool.copy')}</span>
                </>
              )}
            </button>
          </div>

          <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap text-ag-textPrimary text-[11.5px] leading-relaxed select-text font-mono pr-8 custom-scrollbar">
            {outputStr || t('chat.tool.noOutput')}
          </pre>
        </div>
      )}
    </div>
  );
});

ToolAccordion.displayName = 'ToolAccordion';
