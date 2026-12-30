import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, RefreshCw } from 'lucide-react';
import {
  MCP_APP_DEFAULT_PROTOCOL_VERSION,
  type McpAppResourcePayload,
  type McpAppToolCallResult,
} from '@harni/types';
import { useI18n } from '../../i18n/useI18n.js';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';
import { apiFetch } from '../../store/utils.js';
import {
  buildMcpAppHostCapabilities,
  buildMcpAppHostContext,
  extractTextFromUiMessage,
  isSafeExternalHttpUrl,
  parseFileUriToPath,
  type McpAppSurface,
} from './mcpAppHostProtocol.js';

export interface McpAppHostFrameProps {
  serverName: string;
  toolName: string;
  resourceUri: string;
  title?: string;
  surface: McpAppSurface;
  toolInput?: Record<string, unknown>;
  initialToolResult?: McpAppToolCallResult;
  autoInvokeEntrypoint?: boolean;
  updateSeq?: number;
  reloadKey?: number;
  className?: string;
}

interface IncomingJsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
}

const INLINE_MIN_HEIGHT_PX = 150;
const INLINE_DEFAULT_MAX_HEIGHT_PX = 800;
const INLINE_UNBOUNDED_MAX_HEIGHT_PX = 10000;

export const McpAppHostFrame: React.FC<McpAppHostFrameProps> = ({
  serverName,
  toolName,
  resourceUri,
  title,
  surface,
  toolInput,
  initialToolResult,
  autoInvokeEntrypoint = false,
  updateSeq = 0,
  reloadKey = 0,
  className = '',
}) => {
  const { t } = useI18n();
  const { theme, locale } = useAgentStore(
    useShallow((s) => ({
      theme: s.theme,
      locale: s.locale,
    })),
  );

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const initializedRef = useRef(false);
  const lastSentContextKeyRef = useRef<string | null>(null);
  const latestToolInputRef = useRef<Record<string, unknown>>(toolInput ?? {});
  const latestToolResultRef = useRef<McpAppToolCallResult | undefined>(initialToolResult);
  const inFlightControllersRef = useRef<Set<AbortController>>(new Set());
  const themeRef = useRef(theme);
  const localeRef = useRef(locale);
  const surfaceRef = useRef(surface);
  const scrollableRef = useRef<boolean>(true);
  const prevUpdateSeqRef = useRef(updateSeq);

  const [resource, setResource] = useState<McpAppResourcePayload | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [internalRetry, setInternalRetry] = useState(0);
  const [inlineHeight, setInlineHeight] = useState(INLINE_MIN_HEIGHT_PX);

  themeRef.current = theme;
  localeRef.current = locale;
  surfaceRef.current = surface;
  scrollableRef.current = resource?.scrollable ?? true;
  latestToolInputRef.current = toolInput ?? {};

  const abortAllInFlight = useCallback(() => {
    for (const controller of inFlightControllersRef.current) {
      controller.abort();
    }
    inFlightControllersRef.current.clear();
  }, []);

  const postToIframe = useCallback((message: Record<string, unknown>) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(message, '*');
  }, []);

  const pushToolLifecycleToIframe = useCallback(() => {
    if (!initializedRef.current) return;
    postToIframe({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-input',
      params: {
        arguments: latestToolInputRef.current ?? {},
      },
    });
    if (latestToolResultRef.current !== undefined) {
      postToIframe({
        jsonrpc: '2.0',
        method: 'ui/notifications/tool-result',
        params: latestToolResultRef.current,
      });
    }
  }, [postToIframe]);

  // Synchronize explicit prop updates into refs and push when updateSeq increments
  useEffect(() => {
    if (initialToolResult !== undefined) {
      latestToolResultRef.current = initialToolResult;
    }
    if (updateSeq !== prevUpdateSeqRef.current) {
      prevUpdateSeqRef.current = updateSeq;
      if (initializedRef.current) {
        pushToolLifecycleToIframe();
      }
    }
  }, [initialToolResult, toolInput, updateSeq, pushToolLifecycleToIframe]);

  // Fetch resource HTML (and optionally auto-invoke entrypoint tool with {})
  useEffect(() => {
    let cancelled = false;
    initializedRef.current = false;
    lastSentContextKeyRef.current = null;
    abortAllInFlight();
    setIsLoading(true);
    setError(null);
    setResource(null);
    setInlineHeight(INLINE_MIN_HEIGHT_PX);

    if (initialToolResult !== undefined) {
      latestToolResultRef.current = initialToolResult;
    } else if (autoInvokeEntrypoint) {
      latestToolResultRef.current = undefined;
    }

    const resourceController = new AbortController();
    inFlightControllersRef.current.add(resourceController);

    const load = async () => {
      try {
        const res = await apiFetch(
          `/api/mcp/apps/${encodeURIComponent(serverName)}/resource?uri=${encodeURIComponent(resourceUri)}`,
          { signal: resourceController.signal },
        );
        const data = (await res.json().catch(() => ({}))) as Partial<McpAppResourcePayload> & {
          error?: string;
        };
        if (!res.ok || typeof data.html !== 'string') {
          throw new Error(data.error || t('mcp.apps.loadError'));
        }
        if (cancelled) return;
        scrollableRef.current = data.scrollable ?? true;
        setResource(data as McpAppResourcePayload);
        setIsLoading(false);
      } catch (err) {
        if (cancelled || resourceController.signal.aborted) return;
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg || t('mcp.apps.loadError'));
        setIsLoading(false);
      } finally {
        inFlightControllersRef.current.delete(resourceController);
      }
    };

    void load();

    let callController: AbortController | null = null;
    if (autoInvokeEntrypoint && initialToolResult === undefined) {
      callController = new AbortController();
      inFlightControllersRef.current.add(callController);
      const activeCallController = callController;
      void (async () => {
        try {
          const res = await apiFetch(
            `/api/mcp/apps/${encodeURIComponent(serverName)}/tools/call`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                name: toolName,
                arguments: latestToolInputRef.current ?? {},
              }),
              signal: activeCallController.signal,
            },
          );
          const data = (await res.json().catch(() => ({}))) as {
            result?: McpAppToolCallResult;
            error?: string;
          };
          if (cancelled || activeCallController.signal.aborted) return;
          if (res.ok && data.result) {
            latestToolResultRef.current = data.result;
            if (initializedRef.current) {
              postToIframe({
                jsonrpc: '2.0',
                method: 'ui/notifications/tool-result',
                params: data.result,
              });
            }
          }
        } catch {
          // Entrypoint call failures are surfaced when the app retries or via tools/call
        } finally {
          inFlightControllersRef.current.delete(activeCallController);
        }
      })();
    }

    return () => {
      cancelled = true;
      abortAllInFlight();
    };
  }, [
    serverName,
    toolName,
    resourceUri,
    autoInvokeEntrypoint,
    reloadKey,
    internalRetry,
    abortAllInFlight,
    postToIframe,
    t,
  ]);

  // Register JSON-RPC 2.0 postMessage bridge strictly scoped to iframe.contentWindow
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const iframeWindow = iframeRef.current?.contentWindow;
      if (!iframeWindow || event.source !== iframeWindow) {
        return;
      }

      const raw = event.data;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return;
      }

      const msg = raw as IncomingJsonRpcMessage;
      if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
        return;
      }

      const hasId = msg.id !== undefined && msg.id !== null;
      const replyResult = (result: unknown) => {
        if (!hasId) return;
        postToIframe({ jsonrpc: '2.0', id: msg.id, result });
      };
      const replyError = (code: number, message: string) => {
        if (!hasId) return;
        postToIframe({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
      };

      switch (msg.method) {
        case 'ui/initialize': {
          const params =
            msg.params && typeof msg.params === 'object'
              ? (msg.params as { protocolVersion?: unknown })
              : {};
          const protocolVersion =
            typeof params.protocolVersion === 'string' && params.protocolVersion.trim()
              ? params.protocolVersion.trim()
              : MCP_APP_DEFAULT_PROTOCOL_VERSION;
          const initScrollable = scrollableRef.current;
          lastSentContextKeyRef.current = `${themeRef.current}|${localeRef.current}|${surfaceRef.current}|${initScrollable}`;
          replyResult({
            protocolVersion,
            hostInfo: { name: 'harni', version: '0.1.0' },
            hostCapabilities: buildMcpAppHostCapabilities(surfaceRef.current),
            hostContext: buildMcpAppHostContext({
              theme: themeRef.current,
              locale: localeRef.current,
              surface: surfaceRef.current,
              scrollable: initScrollable,
            }),
          });
          return;
        }

        case 'ui/notifications/initialized': {
          initializedRef.current = true;
          pushToolLifecycleToIframe();
          return;
        }

        case 'ping': {
          replyResult({});
          return;
        }

        case 'tools/call': {
          const params =
            msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
              ? (msg.params as { name?: unknown; arguments?: unknown })
              : {};
          const targetToolName = typeof params.name === 'string' ? params.name.trim() : '';
          const targetArgs =
            params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
              ? (params.arguments as Record<string, unknown>)
              : {};
          if (!targetToolName) {
            replyError(-32602, 'Invalid tool name');
            return;
          }

          const controller = new AbortController();
          inFlightControllersRef.current.add(controller);
          void (async () => {
            try {
              const res = await apiFetch(
                `/api/mcp/apps/${encodeURIComponent(serverName)}/tools/call`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ name: targetToolName, arguments: targetArgs }),
                  signal: controller.signal,
                },
              );
              const data = (await res.json().catch(() => ({}))) as {
                result?: McpAppToolCallResult;
                error?: string;
              };
              if (controller.signal.aborted) return;
              if (!res.ok) {
                replyError(-32603, data.error || `Tool call failed (${res.status})`);
                return;
              }
              replyResult(data.result ?? {});
            } catch (err) {
              if (controller.signal.aborted) return;
              replyError(-32603, err instanceof Error ? err.message : String(err));
            } finally {
              inFlightControllersRef.current.delete(controller);
            }
          })();
          return;
        }

        case 'ui/open-link': {
          const params =
            msg.params && typeof msg.params === 'object'
              ? (msg.params as { url?: unknown })
              : {};
          const targetUrl = typeof params.url === 'string' ? params.url.trim() : '';
          if (isSafeExternalHttpUrl(targetUrl)) {
            window.open(targetUrl, '_blank', 'noopener,noreferrer');
            replyResult({});
          } else {
            replyResult({ isError: true });
          }
          return;
        }

        case 'ui/message': {
          if (surfaceRef.current === 'global') {
            replyResult({ isError: true });
            return;
          }
          const text = extractTextFromUiMessage(msg.params);
          if (!text) {
            replyResult({ isError: true });
            return;
          }
          useAgentStore.getState().sendPrompt(text);
          replyResult({});
          return;
        }

        case 'ui/notifications/size-changed': {
          if (surfaceRef.current !== 'inline') return;
          const params =
            msg.params && typeof msg.params === 'object'
              ? (msg.params as { height?: unknown })
              : {};
          if (typeof params.height === 'number' && Number.isFinite(params.height)) {
            const maxHeight =
              scrollableRef.current === false
                ? INLINE_UNBOUNDED_MAX_HEIGHT_PX
                : INLINE_DEFAULT_MAX_HEIGHT_PX;
            const clamped = Math.max(
              INLINE_MIN_HEIGHT_PX,
              Math.min(maxHeight, Math.ceil(params.height)),
            );
            setInlineHeight(clamped);
          }
          return;
        }

        case 'com.google.antigravity/toggle-aux-pane': {
          if (surfaceRef.current === 'global') {
            replyResult({ isError: true });
            return;
          }
          const params =
            msg.params && typeof msg.params === 'object'
              ? (msg.params as { tabType?: unknown; uri?: unknown })
              : {};
          if (params.tabType === 'fileView' && typeof params.uri === 'string') {
            const filePath = parseFileUriToPath(params.uri);
            if (filePath) {
              useAgentStore.getState().openFile(filePath);
              replyResult({});
              return;
            }
          }
          replyResult({ isError: true });
          return;
        }

        case 'ui/request-display-mode': {
          replyResult({ mode: 'inline' });
          return;
        }

        case 'notifications/message': {
          console.debug('[McpApp]', serverName, msg.params);
          return;
        }

        default: {
          if (hasId) {
            replyError(-32601, `Method not found: ${msg.method}`);
          }
        }
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
    };
  }, [serverName, postToIframe, pushToolLifecycleToIframe]);

  // Push live theme/locale updates to an initialized iframe
  useEffect(() => {
    if (!initializedRef.current) return;
    const effectiveScrollable = resource?.scrollable ?? true;
    const nextKey = `${theme}|${locale}|${surface}|${effectiveScrollable}`;
    if (lastSentContextKeyRef.current === nextKey) return;
    lastSentContextKeyRef.current = nextKey;
    postToIframe({
      jsonrpc: '2.0',
      method: 'ui/notifications/host-context-changed',
      params: buildMcpAppHostContext({
        theme,
        locale,
        surface,
        scrollable: effectiveScrollable,
      }),
    });
  }, [theme, locale, surface, resource?.scrollable, postToIframe]);

  const containerBorderClass =
    resource?.prefersBorder === false ? '' : 'border border-ag-border';

  if (isLoading) {
    return (
      <div
        data-testid="mcp-app-loading"
        className={`flex flex-col items-center justify-center bg-ag-bg text-ag-textMuted p-6 ${
          surface === 'inline' ? 'min-h-[150px] rounded-xl' : 'h-full w-full'
        } ${containerBorderClass} ${className}`}
      >
        <Loader2 className="h-5 w-5 animate-spin text-ag-primary mb-2" />
        <span className="text-xs">{t('mcp.apps.loading')}</span>
      </div>
    );
  }

  if (error || !resource) {
    return (
      <div
        data-testid="mcp-app-error"
        className={`flex flex-col items-center justify-center bg-ag-bg text-ag-textSecondary p-6 text-center ${
          surface === 'inline' ? 'min-h-[150px] rounded-xl' : 'h-full w-full'
        } ${containerBorderClass} ${className}`}
      >
        <AlertCircle className="h-5 w-5 text-rose-500 mb-2" />
        <p className="text-xs max-w-md mb-3">{error || t('mcp.apps.loadError')}</p>
        <button
          type="button"
          onClick={() => setInternalRetry((n) => n + 1)}
          className="flex items-center space-x-1.5 rounded-lg border border-ag-border bg-ag-panel px-3 py-1.5 text-xs font-medium text-ag-textPrimary hover:bg-ag-sidebar transition-colors cursor-pointer shadow-soft"
        >
          <RefreshCw className="h-3.5 w-3.5 text-ag-primary" />
          <span>{t('mcp.apps.retry')}</span>
        </button>
      </div>
    );
  }

  return (
    <div
      className={`w-full overflow-hidden bg-ag-panel ${
        surface === 'inline' ? 'rounded-xl' : 'h-full'
      } ${containerBorderClass} ${className}`}
      style={surface === 'inline' ? { height: `${inlineHeight}px` } : undefined}
    >
      <iframe
        ref={iframeRef}
        data-testid="mcp-app-iframe"
        title={title || toolName}
        sandbox="allow-scripts allow-forms"
        srcDoc={resource.html}
        scrolling={surface === 'inline' && resource.scrollable === false ? 'no' : 'auto'}
        className="h-full w-full border-0 bg-transparent block"
      />
    </div>
  );
};

export default McpAppHostFrame;
