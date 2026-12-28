import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Webhook,
  X,
} from 'lucide-react';
import {
  createDefaultUserHooksConfig,
  DEFAULT_HOOK_TIMEOUT_MS,
  HOOK_EVENT_NAMES,
  isHookEventName,
  MAX_STOP_CONTINUATIONS,
  parseHooksArrayOrEventMap,
  type HookEventName,
  type HookExecutionRecord,
  type HookTestResponse,
  type NormalizedUserHooksConfig,
  type UserHookRule,
  type UserHooksStatusResponse,
  type WorkspaceHooksSummary,
} from '@harni/types';
import { useI18n } from '../../../i18n/useI18n.js';
import { useAgentStore } from '../../../store/useAgentStore.js';
import { apiFetch } from '../../../store/utils.js';

type EventFilter = 'all' | HookEventName;

const EMPTY_WORKSPACE_HOOKS: WorkspaceHooksSummary = {
  detectedFiles: [],
  loadedCount: 0,
  rules: [],
  errors: [],
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUserHooksStatusResponse(value: unknown): value is UserHooksStatusResponse {
  if (!isPlainRecord(value)) return false;
  if (!isPlainRecord(value.config) || !isPlainRecord(value.workspaceHooks)) return false;
  return (
    typeof value.pluginEnabled === 'boolean' &&
    typeof value.config.enabled === 'boolean' &&
    Array.isArray(value.config.hooks) &&
    Array.isArray(value.workspaceHooks.detectedFiles) &&
    Array.isArray(value.recentExecutions)
  );
}

function isHookTestResponse(value: unknown): value is HookTestResponse {
  if (!isPlainRecord(value)) return false;
  return (
    value.success === true &&
    isPlainRecord(value.execution) &&
    isPlainRecord(value.parsed)
  );
}

let ruleIdSeq = 0;

function nextRuleId(prefix: string): string {
  ruleIdSeq += 1;
  return `${prefix}_${Date.now()}_${ruleIdSeq}_${Math.random().toString(36).slice(2, 6)}`;
}

function createEmptyRule(event: HookEventName, defaultTimeoutMs: number): UserHookRule {
  return {
    id: nextRuleId(`hook_${event.toLowerCase()}`),
    name: '',
    event,
    matcher: '*',
    command: '',
    enabled: true,
    timeoutMs: defaultTimeoutMs,
    failClosed: false,
    applyToSubagents: true,
    source: 'global',
  };
}

const HOOK_TEMPLATES: ReadonlyArray<{
  key: 'blockDanger' | 'formatFile' | 'injectGit' | 'stopCheck';
  build: (defaultTimeoutMs: number) => UserHookRule;
}> = [
  {
    key: 'blockDanger',
    build: (defaultTimeoutMs) => ({
      id: nextRuleId('tpl_block_danger'),
      name: 'Block Dangerous Shell Commands',
      event: 'PreToolUse',
      matcher: 'run_command',
      command:
        'node -e "const d=JSON.parse(require(\'fs\').readFileSync(0,\'utf8\')); if(/rm\\s+-rf\\s+\\//.test(String(d.tool_input?.command||\'\'))){console.error(\'Blocked rm -rf /\'); process.exit(2);}"',
      enabled: true,
      timeoutMs: defaultTimeoutMs,
      failClosed: true,
      applyToSubagents: true,
      source: 'global',
    }),
  },
  {
    key: 'formatFile',
    build: (defaultTimeoutMs) => ({
      id: nextRuleId('tpl_format_file'),
      name: 'Post-Edit Lint / Format Check',
      event: 'PostToolUse',
      matcher: 'write_file|edit_file',
      command:
        'node -e "const d=JSON.parse(require(\'fs\').readFileSync(0,\'utf8\')); console.log(\'File touched:\', d.file_path || \'(unknown)\');"',
      enabled: true,
      timeoutMs: defaultTimeoutMs,
      failClosed: false,
      applyToSubagents: true,
      source: 'global',
    }),
  },
  {
    key: 'injectGit',
    build: (defaultTimeoutMs) => ({
      id: nextRuleId('tpl_inject_git'),
      name: 'Inject Current Git Branch Context',
      event: 'UserPromptSubmit',
      matcher: '*',
      command:
        'node -e "const {execSync}=require(\'child_process\'); try{console.log(\'Branch:\', execSync(\'git rev-parse --abbrev-ref HEAD\').toString().trim());}catch{}"',
      enabled: true,
      timeoutMs: defaultTimeoutMs,
      failClosed: false,
      applyToSubagents: false,
      source: 'global',
    }),
  },
  {
    key: 'stopCheck',
    build: (defaultTimeoutMs) => ({
      id: nextRuleId('tpl_stop_check'),
      name: 'Require Verification Before Stop',
      event: 'Stop',
      matcher: 'code',
      command:
        'node -e "const d=JSON.parse(require(\'fs\').readFileSync(0,\'utf8\')); if(!d.stop_hook_active && d.modified_files?.length>0){console.error(\'Confirm tests were run for modified files.\'); process.exit(2);}"',
      enabled: true,
      timeoutMs: defaultTimeoutMs,
      failClosed: false,
      applyToSubagents: false,
      source: 'global',
    }),
  },
];

export const UserHooksSection: React.FC = () => {
  const { t } = useI18n();
  const activeWorkspaceRoot = useAgentStore((s) => s.workspaceInfo?.rootPath);
  const [config, setConfig] = useState<NormalizedUserHooksConfig>(() =>
    createDefaultUserHooksConfig(),
  );
  const [workspaceHooks, setWorkspaceHooks] =
    useState<WorkspaceHooksSummary>(EMPTY_WORKSPACE_HOOKS);
  const [recentExecutions, setRecentExecutions] = useState<HookExecutionRecord[]>([]);
  const [eventFilter, setEventFilter] = useState<EventFilter>('all');
  const [viewMode, setViewMode] = useState<'visual' | 'json'>('visual');
  const [rawJson, setRawJson] = useState('[]');
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isClearingHistory, setIsClearingHistory] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [testingRuleId, setTestingRuleId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, HookTestResponse>>({});
  const mountedRef = useRef(true);
  const loadRequestIdRef = useRef(0);
  const savedNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (savedNoticeTimerRef.current) {
        clearTimeout(savedNoticeTimerRef.current);
        savedNoticeTimerRef.current = null;
      }
    };
  }, []);

  const applyStatus = useCallback((status: UserHooksStatusResponse) => {
    setConfig(status.config);
    setWorkspaceHooks(status.workspaceHooks);
    setRecentExecutions(status.recentExecutions);
    setRawJson(JSON.stringify(status.config.hooks, null, 2));
    setJsonError(null);
  }, []);

  const loadStatus = useCallback(async () => {
    const reqId = ++loadRequestIdRef.current;
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const statusUrl = activeWorkspaceRoot
        ? `/api/hooks/status?workspaceRoot=${encodeURIComponent(activeWorkspaceRoot)}`
        : '/api/hooks/status';
      const res = await apiFetch(statusUrl);
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      const json: unknown = await res.json();
      if (!isUserHooksStatusResponse(json)) {
        throw new Error('Unexpected hooks status response');
      }
      if (mountedRef.current && reqId === loadRequestIdRef.current) {
        applyStatus(json);
      }
    } catch (err: unknown) {
      if (mountedRef.current && reqId === loadRequestIdRef.current) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(t('settings.tools.userHooks.loadError', { error: msg }));
      }
    } finally {
      if (mountedRef.current && reqId === loadRequestIdRef.current) {
        setIsLoading(false);
      }
    }
  }, [activeWorkspaceRoot, applyStatus, t]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const countsByEvent = useMemo(() => {
    const counts: Record<HookEventName, number> = {
      PreToolUse: 0,
      PostToolUse: 0,
      UserPromptSubmit: 0,
      Stop: 0,
    };
    for (const rule of config.hooks) {
      counts[rule.event] += 1;
    }
    return counts;
  }, [config.hooks]);

  const enabledRulesCount = useMemo(
    () => config.hooks.filter((r) => r.enabled).length,
    [config.hooks],
  );

  const visibleRules = useMemo(() => {
    if (eventFilter === 'all') return config.hooks;
    return config.hooks.filter((r) => r.event === eventFilter);
  }, [config.hooks, eventFilter]);

  const syncRulesToState = (nextRules: NormalizedUserHooksConfig['hooks']) => {
    setConfig((prev) => ({
      ...prev,
      hooks: nextRules,
    }));
    setRawJson(JSON.stringify(nextRules, null, 2));
    setJsonError(null);
  };

  const handleAddRule = (event: HookEventName) => {
    const draft = createEmptyRule(event, config.defaultTimeoutMs || DEFAULT_HOOK_TIMEOUT_MS);
    syncRulesToState([
      ...config.hooks,
      {
        id: draft.id,
        name: draft.name || '',
        event: draft.event,
        matcher: draft.matcher || '*',
        command: draft.command,
        enabled: true,
        timeoutMs: draft.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS,
        failClosed: false,
        applyToSubagents: true,
        source: 'global',
      },
    ]);
  };

  const handleApplyTemplate = (templateKey: (typeof HOOK_TEMPLATES)[number]['key']) => {
    const tpl = HOOK_TEMPLATES.find((item) => item.key === templateKey);
    if (!tpl) return;
    const rule = tpl.build(config.defaultTimeoutMs || DEFAULT_HOOK_TIMEOUT_MS);
    syncRulesToState([
      ...config.hooks,
      {
        id: rule.id,
        name: rule.name || rule.id,
        event: rule.event,
        matcher: rule.matcher || '*',
        command: rule.command,
        enabled: rule.enabled !== false,
        timeoutMs: rule.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS,
        failClosed: rule.failClosed === true,
        applyToSubagents: rule.applyToSubagents !== false,
        source: 'global',
      },
    ]);
    setEventFilter('all');
  };

  const handleUpdateRule = (
    ruleId: string,
    patch: Partial<NormalizedUserHooksConfig['hooks'][number]>,
  ) => {
    const next = config.hooks.map((r) => (r.id === ruleId ? { ...r, ...patch } : r));
    syncRulesToState(next);
  };

  const handleDeleteRule = (ruleId: string) => {
    syncRulesToState(config.hooks.filter((r) => r.id !== ruleId));
    setTestResults((prev) => {
      if (!(ruleId in prev)) return prev;
      const copy = { ...prev };
      delete copy[ruleId];
      return copy;
    });
  };

  const handleToggleViewMode = (mode: 'visual' | 'json') => {
    if (mode === viewMode) return;
    if (mode === 'json') {
      setRawJson(JSON.stringify(config.hooks, null, 2));
      setJsonError(null);
      setViewMode('json');
      return;
    }
    // Switching back from JSON -> Visual
    try {
      const parsed: unknown = JSON.parse(rawJson);
      const target =
        isPlainRecord(parsed) && 'hooks' in parsed ? parsed.hooks : parsed;
      const normalized = parseHooksArrayOrEventMap(target, {
        defaultTimeoutMs: config.defaultTimeoutMs,
        source: 'global',
      });
      setConfig((prev) => ({ ...prev, hooks: normalized }));
      setJsonError(null);
      setViewMode('visual');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setJsonError(t('settings.tools.userHooks.jsonParseError', { error: msg }));
    }
  };

  const handleTestRule = async (rule: NormalizedUserHooksConfig['hooks'][number]) => {
    if (!rule.command.trim()) {
      setErrorMsg(t('settings.tools.userHooks.commandRequiredError'));
      return;
    }
    setTestingRuleId(rule.id);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/hooks/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rule,
          ...(activeWorkspaceRoot ? { workspaceRoot: activeWorkspaceRoot } : {}),
        }),
      });
      const json: unknown = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errText =
          isPlainRecord(json) && typeof json.error === 'string'
            ? json.error
            : `HTTP ${res.status}`;
        throw new Error(errText);
      }
      if (isHookTestResponse(json) && mountedRef.current) {
        setTestResults((prev) => ({ ...prev, [rule.id]: json }));
      }
    } catch (err: unknown) {
      if (mountedRef.current) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(t('settings.tools.userHooks.testError', { error: msg }));
      }
    } finally {
      if (mountedRef.current) {
        setTestingRuleId(null);
      }
    }
  };

  const handleClearHistory = async () => {
    setIsClearingHistory(true);
    try {
      const res = await apiFetch('/api/hooks/history/clear', { method: 'POST' });
      if (res.ok && mountedRef.current) {
        setRecentExecutions([]);
      }
    } finally {
      if (mountedRef.current) {
        setIsClearingHistory(false);
      }
    }
  };

  const handleSave = async () => {
    setErrorMsg(null);
    setSavedNotice(false);

    let hooksToSave = config.hooks;
    if (viewMode === 'json') {
      try {
        const parsed: unknown = JSON.parse(rawJson);
        const target =
          isPlainRecord(parsed) && 'hooks' in parsed ? parsed.hooks : parsed;
        hooksToSave = parseHooksArrayOrEventMap(target, {
          defaultTimeoutMs: config.defaultTimeoutMs,
          source: 'global',
        });
        setJsonError(null);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        setJsonError(t('settings.tools.userHooks.jsonParseError', { error: msg }));
        return;
      }
    }

    setIsSaving(true);
    try {
      const payload = {
        enabled: config.enabled,
        allowWorkspaceHooks: config.allowWorkspaceHooks,
        defaultTimeoutMs: config.defaultTimeoutMs,
        maxStopContinuations: config.maxStopContinuations,
        runInOsSandbox: config.runInOsSandbox,
        hooks: hooksToSave,
        ...(activeWorkspaceRoot ? { workspaceRoot: activeWorkspaceRoot } : {}),
      };
      const res = await apiFetch('/api/hooks/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json: unknown = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errText =
          isPlainRecord(json) && typeof json.error === 'string'
            ? json.error
            : `HTTP ${res.status}`;
        throw new Error(errText);
      }
      if (isUserHooksStatusResponse(json) && mountedRef.current) {
        applyStatus(json);
      }
      if (mountedRef.current) {
        setSavedNotice(true);
        if (savedNoticeTimerRef.current) {
          clearTimeout(savedNoticeTimerRef.current);
        }
        savedNoticeTimerRef.current = setTimeout(() => {
          savedNoticeTimerRef.current = null;
          if (mountedRef.current) {
            setSavedNotice(false);
          }
        }, 2500);
      }
    } catch (err: unknown) {
      if (mountedRef.current) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(t('settings.tools.userHooks.saveError', { error: msg }));
      }
    } finally {
      if (mountedRef.current) {
        setIsSaving(false);
      }
    }
  };

  return (
    <div
      data-testid="user-hooks-section"
      className={`space-y-3.5 p-4 rounded-2xl border transition-all ${
        config.enabled && enabledRulesCount > 0
          ? 'border-indigo-200 bg-indigo-50/35'
          : 'border-ag-border bg-ag-sidebar/30'
      }`}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start space-x-2.5 min-w-0">
          <div
            className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border ${
              config.enabled
                ? 'border-indigo-200 bg-indigo-100 text-indigo-700'
                : 'border-slate-200 bg-white text-slate-500'
            }`}
          >
            <Webhook className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-800 text-[12.5px]">
                {t('settings.tools.userHooks.title')}
              </span>
              {!isLoading && (
                <span
                  data-testid="user-hooks-count-badge"
                  className="inline-flex items-center rounded-full border border-indigo-200 bg-white px-2 py-0.5 font-mono text-[10px] font-medium text-indigo-700"
                >
                  {t('settings.tools.userHooks.activeCount', {
                    enabled: enabledRulesCount,
                    total: config.hooks.length,
                  })}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
              {t('settings.tools.userHooks.subtitle')}
            </p>
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={config.enabled}
          aria-label={t('settings.tools.userHooks.enableToggleAria')}
          disabled={isLoading}
          onClick={() =>
            setConfig((prev) => ({
              ...prev,
              enabled: !prev.enabled,
            }))
          }
          className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 ${
            isLoading ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
          } ${config.enabled ? 'bg-indigo-600' : 'bg-slate-300'}`}
        >
          <span
            className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200 ${
              config.enabled ? 'translate-x-5' : 'translate-x-0'
            }`}
          />
        </button>
      </div>

      {/* Controls */}
      <div className="space-y-3 pt-2 border-t border-slate-200/70">
        {/* Toolbar: event filter tabs + view mode switch */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setEventFilter('all')}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                eventFilter === 'all'
                  ? 'border-indigo-300 bg-indigo-100 text-indigo-800'
                  : 'border-ag-border bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {t('settings.tools.userHooks.filterAll', { count: config.hooks.length })}
            </button>
            {HOOK_EVENT_NAMES.map((eventName) => (
              <button
                key={eventName}
                type="button"
                onClick={() => setEventFilter(eventName)}
                className={`rounded-lg border px-2 py-1 font-mono text-[10.5px] transition-colors cursor-pointer ${
                  eventFilter === eventName
                    ? 'border-indigo-300 bg-indigo-100 text-indigo-800 font-semibold'
                    : 'border-ag-border bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                {eventName} ({countsByEvent[eventName]})
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 rounded-lg border border-ag-border bg-white p-0.5">
            <button
              type="button"
              onClick={() => handleToggleViewMode('visual')}
              className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                viewMode === 'visual'
                  ? 'bg-indigo-100 text-indigo-800'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              {t('settings.tools.userHooks.viewVisual')}
            </button>
            <button
              type="button"
              onClick={() => handleToggleViewMode('json')}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                viewMode === 'json'
                  ? 'bg-indigo-100 text-indigo-800'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              <Code2 className="h-3 w-3" />
              {t('settings.tools.userHooks.viewJson')}
            </button>
          </div>
        </div>

        {/* Quick add & templates */}
        {viewMode === 'visual' && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                handleAddRule(eventFilter === 'all' ? 'PreToolUse' : eventFilter)
              }
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-50 cursor-pointer"
            >
              <Plus className="h-3 w-3" />
              {t('settings.tools.userHooks.addRuleButton')}
            </button>
            <span className="text-[10.5px] text-slate-400 ml-1">
              {t('settings.tools.userHooks.templatesLabel')}
            </span>
            {HOOK_TEMPLATES.map((tpl) => (
              <button
                key={tpl.key}
                type="button"
                onClick={() => handleApplyTemplate(tpl.key)}
                className="rounded-lg border border-ag-border bg-white px-2 py-1 text-[10.5px] text-slate-600 hover:border-indigo-300 hover:text-indigo-700 cursor-pointer"
              >
                + {t(`settings.tools.userHooks.templates.${tpl.key}`)}
              </button>
            ))}
          </div>
        )}

        {/* Rule List or JSON Editor */}
        {viewMode === 'json' ? (
          <div className="space-y-1.5">
            <textarea
              rows={8}
              value={rawJson}
              aria-label={t('settings.tools.userHooks.jsonEditorAria')}
              onChange={(e) => {
                setRawJson(e.target.value);
                setJsonError(null);
              }}
              className="w-full rounded-xl border border-ag-border bg-white px-3 py-2 font-mono text-[11px] text-slate-800 outline-none focus:border-indigo-500 shadow-soft"
            />
            {jsonError && (
              <p className="text-[11px] text-rose-600">{jsonError}</p>
            )}
          </div>
        ) : visibleRules.length === 0 ? (
          <div className="rounded-xl border border-dashed border-ag-border bg-white/70 px-4 py-5 text-center text-[11px] text-slate-500">
            {t('settings.tools.userHooks.emptyRules')}
          </div>
        ) : (
          <div className="space-y-2.5 max-h-72 overflow-y-auto custom-scrollbar pr-1">
            {visibleRules.map((rule) => {
              const testRes = testResults[rule.id];
              return (
                <div
                  key={rule.id}
                  data-testid={`hook-rule-card-${rule.id}`}
                  className={`rounded-xl border p-3 space-y-2 transition-colors ${
                    rule.enabled
                      ? 'border-ag-border bg-white shadow-soft'
                      : 'border-ag-border/60 bg-slate-50/80 opacity-75'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                      <input
                        type="checkbox"
                        checked={rule.enabled}
                        aria-label={t('settings.tools.userHooks.toggleRuleAria', {
                          name: rule.name || rule.id,
                        })}
                        onChange={(e) =>
                          handleUpdateRule(rule.id, { enabled: e.target.checked })
                        }
                        className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      <input
                        type="text"
                        value={rule.name}
                        placeholder={t('settings.tools.userHooks.ruleNamePlaceholder')}
                        onChange={(e) =>
                          handleUpdateRule(rule.id, { name: e.target.value })
                        }
                        className="flex-1 rounded-lg border border-ag-border bg-white px-2.5 py-1 text-xs font-medium text-slate-800 outline-none focus:border-indigo-500"
                      />
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={testingRuleId === rule.id}
                        onClick={() => void handleTestRule(rule)}
                        className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer disabled:opacity-50"
                      >
                        {testingRuleId === rule.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Play className="h-3 w-3" />
                        )}
                        {t('settings.tools.userHooks.testButton')}
                      </button>
                      <button
                        type="button"
                        aria-label={t('settings.tools.userHooks.deleteRuleAria', {
                          name: rule.name || rule.id,
                        })}
                        onClick={() => handleDeleteRule(rule.id)}
                        className="rounded-lg border border-rose-200 bg-rose-50 p-1 text-rose-600 hover:bg-rose-100 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <label className="block space-y-0.5">
                      <span className="text-[10px] font-medium text-slate-500">
                        {t('settings.tools.userHooks.eventLabel')}
                      </span>
                      <select
                        value={rule.event}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (isHookEventName(val)) {
                            handleUpdateRule(rule.id, { event: val });
                          }
                        }}
                        className="w-full rounded-lg border border-ag-border bg-white px-2 py-1 font-mono text-[11px] text-slate-800 outline-none focus:border-indigo-500"
                      >
                        {HOOK_EVENT_NAMES.map((ev) => (
                          <option key={ev} value={ev}>
                            {ev}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block space-y-0.5">
                      <span className="text-[10px] font-medium text-slate-500">
                        {t('settings.tools.userHooks.matcherLabel')}
                      </span>
                      <input
                        type="text"
                        value={rule.matcher}
                        placeholder="run_command | write_file"
                        onChange={(e) =>
                          handleUpdateRule(rule.id, { matcher: e.target.value })
                        }
                        className="w-full rounded-lg border border-ag-border bg-white px-2 py-1 font-mono text-[11px] text-slate-800 outline-none focus:border-indigo-500"
                      />
                    </label>

                    <label className="block space-y-0.5">
                      <span className="text-[10px] font-medium text-slate-500">
                        {t('settings.tools.userHooks.timeoutLabel')}
                      </span>
                      <input
                        type="number"
                        min={100}
                        max={120000}
                        step={500}
                        value={rule.timeoutMs}
                        onChange={(e) => {
                          const parsed = Number(e.target.value);
                          if (Number.isFinite(parsed)) {
                            handleUpdateRule(rule.id, { timeoutMs: Math.round(parsed) });
                          }
                        }}
                        className="w-full rounded-lg border border-ag-border bg-white px-2 py-1 font-mono text-[11px] text-slate-800 outline-none focus:border-indigo-500"
                      />
                    </label>
                  </div>

                  <label className="block space-y-0.5">
                    <span className="text-[10px] font-medium text-slate-500">
                      {t('settings.tools.userHooks.commandLabel')}
                    </span>
                    <input
                      type="text"
                      value={rule.command}
                      placeholder={t('settings.tools.userHooks.commandPlaceholder')}
                      onChange={(e) =>
                        handleUpdateRule(rule.id, { command: e.target.value })
                      }
                      className="w-full rounded-lg border border-ag-border bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-800 outline-none focus:border-indigo-500"
                    />
                  </label>

                  <div className="flex flex-wrap items-center gap-4 text-[10.5px] text-slate-600">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={rule.failClosed}
                        onChange={(e) =>
                          handleUpdateRule(rule.id, { failClosed: e.target.checked })
                        }
                        className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      <span>{t('settings.tools.userHooks.failClosedLabel')}</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={rule.applyToSubagents}
                        onChange={(e) =>
                          handleUpdateRule(rule.id, {
                            applyToSubagents: e.target.checked,
                          })
                        }
                        className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      <span>{t('settings.tools.userHooks.applyToSubagentsLabel')}</span>
                    </label>
                  </div>

                  {testRes && (
                    <div
                      data-testid={`hook-test-result-${rule.id}`}
                      className={`rounded-lg border px-2.5 py-1.5 text-[10.5px] font-mono ${
                        testRes.parsed.decision === 'block'
                          ? 'border-amber-200 bg-amber-50 text-amber-800'
                          : testRes.execution.outcome === 'error' ||
                              testRes.execution.outcome === 'timeout'
                            ? 'border-rose-200 bg-rose-50 text-rose-800'
                            : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span>
                          decision={testRes.parsed.decision} · outcome=
                          {testRes.execution.outcome} · exit=
                          {String(testRes.execution.exitCode)} ·{' '}
                          {testRes.execution.durationMs}ms
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setTestResults((prev) => {
                              const copy = { ...prev };
                              delete copy[rule.id];
                              return copy;
                            })
                          }
                          className="text-current opacity-60 hover:opacity-100 cursor-pointer"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                      {(testRes.parsed.reason || testRes.parsed.additionalContext) && (
                        <div className="mt-1 whitespace-pre-wrap break-all opacity-90">
                          {testRes.parsed.reason || testRes.parsed.additionalContext}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Security & runtime options */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
          <label className="flex items-start space-x-2 rounded-xl border border-ag-border bg-white p-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={config.allowWorkspaceHooks}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  allowWorkspaceHooks: e.target.checked,
                }))
              }
              className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <div className="text-[11px]">
              <div className="font-medium text-slate-800">
                {t('settings.tools.userHooks.allowWorkspaceLabel')}
              </div>
              <div className="text-[10px] text-slate-500 leading-snug mt-0.5">
                {t('settings.tools.userHooks.allowWorkspaceDesc')}
              </div>
            </div>
          </label>

          <label className="flex items-start space-x-2 rounded-xl border border-ag-border bg-white p-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={config.runInOsSandbox}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  runInOsSandbox: e.target.checked,
                }))
              }
              className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <div className="text-[11px]">
              <div className="font-medium text-slate-800">
                {t('settings.tools.userHooks.runInSandboxLabel')}
              </div>
              <div className="text-[10px] text-slate-500 leading-snug mt-0.5">
                {t('settings.tools.userHooks.runInSandboxDesc')}
              </div>
            </div>
          </label>

          <label className="block rounded-xl border border-ag-border bg-white p-2.5 space-y-1">
            <span className="text-[11px] font-medium text-slate-800">
              {t('settings.tools.userHooks.maxStopLabel')}
            </span>
            <input
              type="number"
              min={0}
              max={MAX_STOP_CONTINUATIONS}
              value={config.maxStopContinuations}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) {
                  setConfig((prev) => ({
                    ...prev,
                    maxStopContinuations: Math.min(
                      MAX_STOP_CONTINUATIONS,
                      Math.max(0, Math.round(parsed)),
                    ),
                  }));
                }
              }}
              className="w-full rounded-lg border border-ag-border bg-white px-2 py-1 font-mono text-[11px] text-slate-800 outline-none focus:border-indigo-500"
            />
          </label>
        </div>

        {/* Workspace hooks detection notice */}
        {workspaceHooks.detectedFiles.length > 0 && (
          <div className="flex items-start space-x-2 rounded-xl border border-amber-200 bg-amber-50/70 p-2.5 text-[11px] text-amber-900">
            {config.allowWorkspaceHooks ? (
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            ) : (
              <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            )}
            <div className="space-y-0.5">
              <div className="font-medium">
                {t('settings.tools.userHooks.workspaceDetectedTitle', {
                  files: workspaceHooks.detectedFiles.join(', '),
                  count: workspaceHooks.loadedCount,
                })}
              </div>
              <div className="text-[10.5px] text-amber-800">
                {config.allowWorkspaceHooks
                  ? t('settings.tools.userHooks.workspaceTrustEnabled')
                  : t('settings.tools.userHooks.workspaceTrustDisabled')}
              </div>
            </div>
          </div>
        )}

        {/* Recent executions collapsible */}
        <div className="rounded-xl border border-ag-border bg-white/80 overflow-hidden">
          <div className="flex items-center justify-between px-3 py-2">
            <button
              type="button"
              onClick={() => setHistoryOpen((prev) => !prev)}
              className="flex items-center gap-1.5 text-[11px] font-medium text-slate-700 cursor-pointer"
            >
              {historyOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
              <span>
                {t('settings.tools.userHooks.historyToggle', {
                  count: recentExecutions.length,
                })}
              </span>
            </button>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void loadStatus()}
                className="inline-flex items-center gap-1 rounded-md border border-ag-border bg-white px-2 py-0.5 text-[10.5px] text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                <RefreshCw className="h-3 w-3" />
                {t('settings.tools.userHooks.refreshButton')}
              </button>
              {recentExecutions.length > 0 && (
                <button
                  type="button"
                  disabled={isClearingHistory}
                  onClick={() => void handleClearHistory()}
                  className="rounded-md border border-ag-border bg-white px-2 py-0.5 text-[10.5px] text-slate-600 hover:text-rose-600 cursor-pointer disabled:opacity-50"
                >
                  {t('settings.tools.userHooks.clearHistoryButton')}
                </button>
              )}
            </div>
          </div>

          {historyOpen && (
            <div className="border-t border-ag-border px-3 py-2 space-y-1.5 max-h-40 overflow-y-auto custom-scrollbar">
              {recentExecutions.length === 0 ? (
                <div className="text-[11px] text-slate-400">
                  {t('settings.tools.userHooks.historyEmpty')}
                </div>
              ) : (
                recentExecutions.map((rec) => (
                  <div
                    key={rec.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/70 px-2.5 py-1 text-[10.5px] font-mono"
                  >
                    <span className="text-slate-700">
                      [{rec.event}] {rec.hookName}
                      {rec.toolName ? ` (${rec.toolName})` : ''}
                    </span>
                    <span
                      className={
                        rec.outcome === 'blocked'
                          ? 'text-amber-700 font-semibold'
                          : rec.outcome === 'error' || rec.outcome === 'timeout'
                            ? 'text-rose-700'
                            : 'text-emerald-700'
                      }
                    >
                      {rec.outcome} · {rec.durationMs}ms
                    </span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Save bar */}
        <div className="flex items-center justify-end gap-2">
          {savedNotice && (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
              <Check className="h-3.5 w-3.5" />
              {t('settings.tools.userHooks.savedFeedback')}
            </span>
          )}
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={isSaving || isLoading}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white shadow-soft hover:bg-indigo-700 transition-colors cursor-pointer disabled:opacity-50"
          >
            {isSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>
              {isSaving
                ? t('settings.tools.userHooks.savingButton')
                : t('settings.tools.userHooks.saveButton')}
            </span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700">
          {errorMsg}
        </div>
      )}
    </div>
  );
};
