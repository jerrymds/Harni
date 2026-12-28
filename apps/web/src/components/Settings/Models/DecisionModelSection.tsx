import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Globe,
  Key,
  Loader2,
  Lock,
  Sliders,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  DECISION_AUTH_MODES,
  DECISION_PROVIDERS,
  DEFAULT_DECISION_BASE_URL,
  DEFAULT_DECISION_MIN_CONFIDENCE,
  DEFAULT_DECISION_MODEL,
  DEFAULT_DECISION_TIMEOUT_MS,
  doesDecisionProviderRequireApiKey,
  getDecisionProviderPreset,
  isDecisionAuthMode,
  isDecisionProviderType,
  resolveDefaultDecisionAuthMode,
  type DecisionAuthMode,
  type DecisionModelConfig,
  type DecisionModelPublicConfig,
  type DecisionProviderType,
  type DecisionStatsSnapshot,
  type DecisionTestResult,
  type UsageLayerSummary,
} from '@harni/types';
import { useI18n } from '../../../i18n/useI18n.js';
import { useAgentStore, useShallow } from '../../../store/useAgentStore.js';
import { apiFetch } from '../../../store/utils.js';
import { isLocalProviderConfig } from '../../../utils/localOnly.js';
import { DecisionModelStatsPanel } from './DecisionModelStatsPanel.js';

const DEFAULT_PUBLIC_CONFIG: DecisionModelPublicConfig = {
  enabled: false,
  provider: 'gemini',
  baseURL: DEFAULT_DECISION_BASE_URL,
  model: DEFAULT_DECISION_MODEL,
  authMode: 'x-goog-api-key',
  useSharedProviderKey: true,
  useSharedGeminiKey: true,
  sharedKeyProvider: 'gemini',
  hasOwnApiKey: false,
  hasSharedProviderKey: false,
  hasSharedGeminiKey: false,
  requiresApiKey: true,
  effectiveAvailable: false,
  blockedByLocalOnly: false,
  timeoutMs: DEFAULT_DECISION_TIMEOUT_MS,
  minConfidence: DEFAULT_DECISION_MIN_CONFIDENCE,
  features: {
    subagentIntent: true,
    memoryRerank: true,
  },
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDecisionModelPublicConfig(value: unknown): value is DecisionModelPublicConfig {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.enabled === 'boolean' &&
    isDecisionProviderType(value.provider) &&
    typeof value.baseURL === 'string' &&
    typeof value.model === 'string' &&
    typeof value.hasOwnApiKey === 'boolean' &&
    typeof value.effectiveAvailable === 'boolean' &&
    typeof value.blockedByLocalOnly === 'boolean' &&
    typeof value.timeoutMs === 'number' &&
    typeof value.minConfidence === 'number' &&
    isPlainRecord(value.features) &&
    typeof value.features.subagentIntent === 'boolean' &&
    typeof value.features.memoryRerank === 'boolean'
  );
}

function normalizePublicConfig(raw: DecisionModelPublicConfig): DecisionModelPublicConfig {
  const preset = getDecisionProviderPreset(raw.provider);
  const baseURL = raw.baseURL;
  const authMode: DecisionAuthMode = isDecisionAuthMode(raw.authMode)
    ? raw.authMode
    : resolveDefaultDecisionAuthMode(raw.provider, baseURL);
  const sharedKeyProvider = preset.sharedKeyProvider;
  const useSharedProviderKey = sharedKeyProvider
    ? Boolean(raw.useSharedProviderKey ?? raw.useSharedGeminiKey)
    : false;
  const hasSharedProviderKey = sharedKeyProvider
    ? Boolean(
        raw.hasSharedProviderKey ??
          (raw.provider === 'gemini' ? raw.hasSharedGeminiKey : false),
      )
    : false;

  return {
    ...raw,
    authMode,
    sharedKeyProvider,
    useSharedProviderKey,
    useSharedGeminiKey: raw.provider === 'gemini' ? useSharedProviderKey : false,
    hasSharedProviderKey,
    hasSharedGeminiKey: Boolean(raw.hasSharedGeminiKey ?? (raw.provider === 'gemini' ? hasSharedProviderKey : false)),
    requiresApiKey:
      typeof raw.requiresApiKey === 'boolean'
        ? raw.requiresApiKey
        : doesDecisionProviderRequireApiKey(raw.provider, baseURL, authMode),
  };
}

function isDecisionTestResult(value: unknown): value is DecisionTestResult {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.ok === 'boolean' &&
    typeof value.model === 'string' &&
    typeof value.latencyMs === 'number'
  );
}

function isDecisionStatsAggregateLike(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.totalCalls === 'number' &&
    typeof value.successCount === 'number' &&
    typeof value.fallbackCount === 'number' &&
    typeof value.failureCount === 'number' &&
    typeof value.successRate === 'number' &&
    typeof value.avgLatencyMs === 'number'
  );
}

function isDecisionStatsSnapshot(value: unknown): value is DecisionStatsSnapshot {
  if (!isPlainRecord(value)) return false;
  if (!isDecisionStatsAggregateLike(value.totals)) return false;
  if (!isPlainRecord(value.byFeature)) return false;
  if (
    !isDecisionStatsAggregateLike(value.byFeature.subagentIntent) ||
    !isDecisionStatsAggregateLike(value.byFeature.memoryRerank) ||
    !isDecisionStatsAggregateLike(value.byFeature.connectionTest)
  ) {
    return false;
  }
  return Array.isArray(value.byModel) && Array.isArray(value.recentEvents);
}

function isUsageLayerSummary(value: unknown): value is UsageLayerSummary {
  if (!isPlainRecord(value)) return false;
  if (!isPlainRecord(value.production) || !isPlainRecord(value.decision)) return false;
  return (
    typeof value.production.totalTokens === 'number' &&
    typeof value.production.estimatedCostUsd === 'number' &&
    typeof value.decision.totalTokens === 'number' &&
    typeof value.decision.estimatedCostUsd === 'number' &&
    typeof value.combinedTokens === 'number' &&
    typeof value.combinedEstimatedCostUsd === 'number' &&
    Array.isArray(value.bySession)
  );
}

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function extractErrorMessage(data: unknown, fallback: string): string {
  if (isPlainRecord(data) && typeof data.error === 'string' && data.error.trim().length > 0) {
    return data.error;
  }
  return fallback;
}

function formatSharedProviderName(provider: 'gemini' | 'openrouter'): string {
  return provider === 'openrouter' ? 'OpenRouter' : 'Gemini';
}

export const DecisionModelSection: React.FC = () => {
  const { t } = useI18n();
  const { localOnlyMode, credentials } = useAgentStore(
    useShallow((s) => ({
      localOnlyMode: s.localOnlyMode,
      credentials: s.credentials,
    })),
  );

  const [config, setConfig] = useState<DecisionModelPublicConfig>(DEFAULT_PUBLIC_CONFIG);
  const [enabled, setEnabled] = useState<boolean>(DEFAULT_PUBLIC_CONFIG.enabled);
  const [provider, setProvider] = useState<DecisionProviderType>(DEFAULT_PUBLIC_CONFIG.provider);
  const [model, setModel] = useState<string>(DEFAULT_PUBLIC_CONFIG.model);
  const [authMode, setAuthMode] = useState<DecisionAuthMode>(DEFAULT_PUBLIC_CONFIG.authMode);
  const [useSharedProviderKey, setUseSharedProviderKey] = useState<boolean>(
    DEFAULT_PUBLIC_CONFIG.useSharedProviderKey,
  );
  const [apiKeyInput, setApiKeyInput] = useState<string>('');
  const [apiKeyTouched, setApiKeyTouched] = useState<boolean>(false);
  const [subagentIntent, setSubagentIntent] = useState<boolean>(
    DEFAULT_PUBLIC_CONFIG.features.subagentIntent,
  );
  const [memoryRerank, setMemoryRerank] = useState<boolean>(
    DEFAULT_PUBLIC_CONFIG.features.memoryRerank,
  );
  const [baseURL, setBaseURL] = useState<string>(DEFAULT_PUBLIC_CONFIG.baseURL);
  const [timeoutMs, setTimeoutMs] = useState<number>(DEFAULT_PUBLIC_CONFIG.timeoutMs);
  const [minConfidence, setMinConfidence] = useState<number>(DEFAULT_PUBLIC_CONFIG.minConfidence);

  const [isAdvancedOpen, setIsAdvancedOpen] = useState<boolean>(false);
  const [isTesting, setIsTesting] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [saved, setSaved] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [stats, setStats] = useState<DecisionStatsSnapshot | null>(null);
  const [usageSummary, setUsageSummary] = useState<UsageLayerSummary | null>(null);
  const [isLoadingStats, setIsLoadingStats] = useState<boolean>(false);
  const [isResettingStats, setIsResettingStats] = useState<boolean>(false);
  const [statsError, setStatsError] = useState<string | null>(null);

  const hasHydratedRef = useRef<boolean>(false);
  const isDirtyRef = useRef<boolean>(false);
  const authModeTouchedRef = useRef<boolean>(false);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (savedTimerRef.current) {
        clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
    };
  }, []);

  const applyPublicConfig = (rawNext: DecisionModelPublicConfig, syncFormFields: boolean) => {
    const next = normalizePublicConfig(rawNext);
    setConfig(next);
    if (syncFormFields) {
      const preset = getDecisionProviderPreset(next.provider);
      setEnabled(next.enabled);
      setProvider(next.provider);
      setModel(next.model || preset.defaultModel);
      setAuthMode(next.authMode);
      setUseSharedProviderKey(next.useSharedProviderKey);
      setSubagentIntent(next.features.subagentIntent);
      setMemoryRerank(next.features.memoryRerank);
      setBaseURL(next.baseURL);
      setTimeoutMs(next.timeoutMs);
      setMinConfidence(next.minConfidence);
      setApiKeyInput('');
      setApiKeyTouched(false);
      isDirtyRef.current = false;
      authModeTouchedRef.current = false;
    }
  };

  const loadStats = async (showError = false) => {
    setIsLoadingStats(true);
    if (showError) {
      setStatsError(null);
    }
    try {
      const [statsRes, usageRes] = await Promise.all([
        apiFetch('/api/decision/stats'),
        apiFetch('/api/decision/usage').catch(() => null),
      ]);
      if (!mountedRef.current) return;
      if (usageRes && usageRes.ok) {
        try {
          const usageData: unknown = await usageRes.json();
          if (mountedRef.current && isUsageLayerSummary(usageData)) {
            setUsageSummary(usageData);
          }
        } catch {
          // Ignore malformed optional usage summary
        }
      }
      if (!statsRes) return;
      if (!statsRes.ok) {
        if (showError) {
          let errData: unknown = null;
          try {
            errData = await statsRes.json();
          } catch {
            errData = null;
          }
          if (mountedRef.current) {
            setStatsError(
              t('settings.models.decision.stats.loadError', {
                error: extractErrorMessage(errData, `HTTP ${statsRes.status}`),
              }),
            );
          }
        }
        return;
      }
      const data: unknown = await statsRes.json();
      if (!mountedRef.current) return;
      if (isDecisionStatsSnapshot(data)) {
        setStats(data);
        setStatsError(null);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (showError) {
        const errMsg = err instanceof Error ? err.message : String(err);
        setStatsError(t('settings.models.decision.stats.loadError', { error: errMsg }));
      }
    } finally {
      if (mountedRef.current) {
        setIsLoadingStats(false);
      }
    }
  };

  const handleResetStats = async () => {
    setIsResettingStats(true);
    setStatsError(null);
    try {
      const res = await apiFetch('/api/decision/stats/reset', {
        method: 'POST',
      });
      let data: unknown = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (!mountedRef.current) return;
      if (!res.ok) {
        setStatsError(
          t('settings.models.decision.stats.resetError', {
            error: extractErrorMessage(data, `HTTP ${res.status}`),
          }),
        );
        return;
      }
      if (isDecisionStatsSnapshot(data)) {
        setStats(data);
      }
      await loadStats(false);
    } catch (err) {
      if (!mountedRef.current) return;
      const errMsg = err instanceof Error ? err.message : String(err);
      setStatsError(t('settings.models.decision.stats.resetError', { error: errMsg }));
    } finally {
      if (mountedRef.current) {
        setIsResettingStats(false);
      }
    }
  };

  useEffect(() => {
    void loadStats(false);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const loadSettings = async () => {
      try {
        const res = await apiFetch('/api/decision/settings');
        if (cancelled || !res || !res.ok) return;
        const data: unknown = await res.json();
        if (cancelled || !isDecisionModelPublicConfig(data)) return;

        const shouldSyncForm = !hasHydratedRef.current || !isDirtyRef.current;
        applyPublicConfig(data, shouldSyncForm);
        hasHydratedRef.current = true;
      } catch {
        // Silently ignore network/mock errors in test environments
      }
    };

    void loadSettings();
    return () => {
      cancelled = true;
    };
  }, [localOnlyMode, credentials]);

  const preset = getDecisionProviderPreset(provider);
  const effectiveBaseURL = baseURL.trim() || preset.defaultBaseURL;
  const requiresApiKey = doesDecisionProviderRequireApiKey(provider, effectiveBaseURL, authMode);
  const sharedKeyProvider = preset.sharedKeyProvider;
  const sharedProviderName = sharedKeyProvider
    ? formatSharedProviderName(sharedKeyProvider)
    : '';
  const sharedProviderKeyReady = sharedKeyProvider
    ? (provider === config.provider && config.hasSharedProviderKey) ||
      Boolean(credentials?.[sharedKeyProvider]?.configured)
    : false;
  const hasMaskedOwnKey =
    provider === config.provider && config.hasOwnApiKey && !apiKeyTouched;
  const hasOwnKeyReady = hasMaskedOwnKey || apiKeyInput.trim().length > 0;
  const hasEffectiveKey = !requiresApiKey
    ? true
    : sharedKeyProvider && useSharedProviderKey
      ? sharedProviderKeyReady
      : hasOwnKeyReady;
  const showBaseUrlInPrimary = provider === 'microsoft' || provider === 'custom';
  const isMissingBaseUrl = !effectiveBaseURL;
  const isBlockedByLocalOnly = localOnlyMode
    ? !isLocalProviderConfig(provider, effectiveBaseURL)
    : provider === config.provider &&
      effectiveBaseURL === config.baseURL &&
      config.blockedByLocalOnly;

  const renderStatusBadge = () => {
    if (!enabled) {
      return (
        <span className="inline-flex items-center rounded-full border border-ag-border bg-ag-sidebar px-2 py-0.5 text-[10px] font-medium text-ag-textMuted">
          {t('settings.models.decision.statusDisabled')}
        </span>
      );
    }
    if (isBlockedByLocalOnly) {
      return (
        <span className="inline-flex items-center space-x-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
          <Lock className="h-2.5 w-2.5" />
          <span>{t('settings.models.decision.statusBlockedLocalOnly')}</span>
        </span>
      );
    }
    if (isMissingBaseUrl) {
      return (
        <span className="inline-flex items-center space-x-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
          <Globe className="h-2.5 w-2.5" />
          <span>{t('settings.models.decision.statusBaseUrlRequired')}</span>
        </span>
      );
    }
    if (!requiresApiKey && !hasOwnKeyReady) {
      return (
        <span className="inline-flex items-center space-x-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
          <CheckCircle2 className="h-2.5 w-2.5" />
          <span>{t('settings.models.decision.keylessReadyBadge')}</span>
        </span>
      );
    }
    if (!hasEffectiveKey) {
      return (
        <span className="inline-flex items-center space-x-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
          <Key className="h-2.5 w-2.5" />
          <span>{t('settings.models.decision.statusNeedsKey')}</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center space-x-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
        <CheckCircle2 className="h-2.5 w-2.5" />
        <span>{t('settings.models.decision.statusActive')}</span>
      </span>
    );
  };

  const handleToggleEnabled = () => {
    const nextEnabled = !enabled;
    isDirtyRef.current = true;
    setEnabled(nextEnabled);
    setSaveError(null);
  };

  const handleProviderChange = (nextProviderRaw: string) => {
    if (!isDecisionProviderType(nextProviderRaw)) return;
    const nextPreset = getDecisionProviderPreset(nextProviderRaw);
    isDirtyRef.current = true;
    authModeTouchedRef.current = false;
    setProvider(nextProviderRaw);
    setBaseURL(nextPreset.defaultBaseURL);
    setModel(nextPreset.defaultModel);
    setAuthMode(nextPreset.defaultAuthMode);
    setUseSharedProviderKey(nextPreset.sharedKeyProvider !== null);
    setApiKeyInput('');
    setApiKeyTouched(false);
    setTestResult(null);
    setSaveError(null);
  };

  const handleBaseUrlChange = (nextUrl: string) => {
    isDirtyRef.current = true;
    setBaseURL(nextUrl);
    if (provider === 'custom' && !authModeTouchedRef.current) {
      setAuthMode(resolveDefaultDecisionAuthMode('custom', nextUrl));
    }
    setTestResult(null);
  };

  const handleClearOwnApiKey = () => {
    isDirtyRef.current = true;
    setApiKeyInput('');
    setApiKeyTouched(true);
    setTestResult(null);
    setSaveError(null);
  };

  const handleTestConnection = async () => {
    setIsTesting(true);
    setTestResult(null);
    setSaveError(null);

    try {
      const payload: Record<string, unknown> = {
        provider,
        authMode,
        baseURL: effectiveBaseURL,
        model: model.trim() || preset.defaultModel,
        useSharedProviderKey: sharedKeyProvider ? useSharedProviderKey : false,
        useSharedGeminiKey: provider === 'gemini' ? useSharedProviderKey : false,
        timeoutMs: Math.round(clampNumber(timeoutMs, 500, 15000, DEFAULT_DECISION_TIMEOUT_MS)),
      };

      const trimmedKey = apiKeyInput.trim();
      if (trimmedKey.length > 0 && !/^[•*]+$/.test(trimmedKey)) {
        payload.apiKey = trimmedKey;
      }

      const res = await apiFetch('/api/decision/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      let data: unknown = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }

      if (!mountedRef.current) return;

      if (res.ok && isDecisionTestResult(data)) {
        if (data.ok) {
          setTestResult({
            ok: true,
            message: t('settings.models.decision.testSuccess', {
              latencyMs: data.latencyMs,
            }),
          });
        } else {
          setTestResult({
            ok: false,
            message: t('settings.models.decision.testFailed', {
              error: data.error || `HTTP ${res.status}`,
            }),
          });
        }
      } else {
        setTestResult({
          ok: false,
          message: t('settings.models.decision.testFailed', {
            error: extractErrorMessage(data, `HTTP ${res.status}`),
          }),
        });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const errMsg = err instanceof Error ? err.message : String(err);
      setTestResult({
        ok: false,
        message: t('settings.models.decision.testFailed', { error: errMsg }),
      });
    } finally {
      if (mountedRef.current) {
        setIsTesting(false);
        void loadStats(false);
      }
    }
  };

  const handleSave = async () => {
    setIsSaving(true);
    setSaveError(null);
    setSaved(false);

    try {
      const clampedTimeout = Math.round(
        clampNumber(timeoutMs, 500, 15000, DEFAULT_DECISION_TIMEOUT_MS),
      );
      const clampedMinConfidence = Number(
        clampNumber(minConfidence, 0.5, 0.99, DEFAULT_DECISION_MIN_CONFIDENCE).toFixed(2),
      );

      const payload: Partial<DecisionModelConfig> = {
        enabled,
        provider,
        authMode,
        baseURL: effectiveBaseURL,
        model: model.trim() || preset.defaultModel,
        useSharedProviderKey: sharedKeyProvider ? useSharedProviderKey : false,
        useSharedGeminiKey: provider === 'gemini' ? useSharedProviderKey : false,
        timeoutMs: clampedTimeout,
        minConfidence: clampedMinConfidence,
        features: {
          subagentIntent,
          memoryRerank,
        },
      };

      if (apiKeyTouched) {
        payload.apiKey = apiKeyInput.trim();
      }

      const res = await apiFetch('/api/decision/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      let data: unknown = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }

      if (!mountedRef.current) return;

      if (!res.ok) {
        setSaveError(
          t('settings.models.decision.saveError', {
            error: extractErrorMessage(data, `HTTP ${res.status}`),
          }),
        );
        return;
      }

      if (isDecisionModelPublicConfig(data)) {
        applyPublicConfig(data, true);
      } else {
        isDirtyRef.current = false;
        setApiKeyInput('');
        setApiKeyTouched(false);
      }

      setSaved(true);
      if (savedTimerRef.current) {
        clearTimeout(savedTimerRef.current);
      }
      savedTimerRef.current = setTimeout(() => {
        if (mountedRef.current) {
          setSaved(false);
        }
        savedTimerRef.current = null;
      }, 2500);
    } catch (err) {
      if (!mountedRef.current) return;
      const errMsg = err instanceof Error ? err.message : String(err);
      setSaveError(t('settings.models.decision.saveError', { error: errMsg }));
    } finally {
      if (mountedRef.current) {
        setIsSaving(false);
      }
    }
  };

  const renderOwnApiKeyInput = () => (
    <div className="space-y-1.5">
      <label
        htmlFor="decision-own-api-key"
        className="flex items-center space-x-1.5 font-medium text-ag-textPrimary text-xs"
      >
        <Key className="h-3.5 w-3.5 text-amber-500" />
        <span>{t('settings.models.decision.ownApiKeyLabel')}</span>
      </label>
      <div className="flex items-center gap-2">
        <input
          id="decision-own-api-key"
          type="password"
          value={apiKeyInput}
          onChange={(e) => {
            isDirtyRef.current = true;
            setApiKeyInput(e.target.value);
            setApiKeyTouched(true);
          }}
          placeholder={
            hasMaskedOwnKey
              ? t('settings.models.decision.ownApiKeyConfiguredPlaceholder')
              : t('settings.models.decision.ownApiKeyPlaceholder')
          }
          className="flex-1 rounded-xl border border-ag-border bg-white px-3.5 py-2 font-mono text-xs text-slate-800 placeholder-slate-400 outline-none focus:border-ag-blue shadow-soft"
        />
        {(hasMaskedOwnKey || apiKeyInput.length > 0) && (
          <button
            type="button"
            onClick={handleClearOwnApiKey}
            className="inline-flex items-center space-x-1 rounded-xl border border-ag-border bg-white px-2.5 py-2 text-[11px] font-medium text-rose-600 hover:bg-rose-50 hover:border-rose-200 transition-colors cursor-pointer shrink-0"
          >
            <Trash2 className="h-3 w-3" />
            <span>{t('settings.models.decision.clearApiKeyButton')}</span>
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className="rounded-2xl border border-ag-border bg-ag-sidebar/40 p-4 shadow-soft space-y-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="flex items-start space-x-3 flex-1 min-w-0">
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border shadow-soft transition-colors ${
              enabled && !isBlockedByLocalOnly && !isMissingBaseUrl && hasEffectiveKey
                ? 'border-ag-blue/30 bg-blue-50 text-ag-blue'
                : 'border-ag-border bg-white text-ag-textMuted'
            }`}
          >
            <Sparkles className="h-4 w-4" />
          </div>

          <div className="space-y-1 flex-1 min-w-0">
            <div className="flex items-center flex-wrap gap-2">
              <span className="font-semibold text-ag-textPrimary text-xs">
                {t('settings.models.decision.title')}
              </span>
              {renderStatusBadge()}
            </div>
            <p className="text-[11px] text-ag-textMuted leading-relaxed">
              {t('settings.models.decision.subtitle')}
            </p>
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={t('settings.models.decision.enableToggleAria')}
          onClick={handleToggleEnabled}
          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus:outline-none ${
            enabled ? 'bg-ag-primary' : 'bg-slate-300'
          }`}
        >
          <span
            className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${
              enabled ? 'translate-x-5' : 'translate-x-0'
            }`}
          />
        </button>
      </div>

      {/* Local-Only Mode Notice Banner */}
      {isBlockedByLocalOnly && (
        <div className="flex items-center space-x-2 rounded-xl border border-amber-200 bg-amber-50/90 px-3 py-2 text-[11px] font-medium text-amber-900">
          <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
          <span>{t('settings.models.decision.localOnlyWarning')}</span>
        </div>
      )}

      {/* Body */}
      <div className="pt-3 border-t border-ag-border space-y-4">
          {/* Provider & Model ID */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label
                htmlFor="decision-provider"
                className="block font-medium text-ag-textPrimary text-xs"
              >
                {t('settings.models.decision.providerLabel')}
              </label>
              <select
                id="decision-provider"
                value={provider}
                onChange={(e) => handleProviderChange(e.target.value)}
                className="w-full rounded-xl border border-ag-border bg-white px-3 py-2 text-xs text-slate-800 outline-none focus:border-ag-blue shadow-soft cursor-pointer"
              >
                {DECISION_PROVIDERS.map((p) => (
                  <option key={p} value={p}>
                    {t(`settings.models.decision.providers.${p}`)}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="decision-model-id"
                className="block font-medium text-ag-textPrimary text-xs"
              >
                {t('settings.models.decision.modelLabel')}
              </label>
              <input
                id="decision-model-id"
                type="text"
                value={model}
                onChange={(e) => {
                  isDirtyRef.current = true;
                  setModel(e.target.value);
                }}
                placeholder={preset.defaultModel || t('settings.models.decision.modelPlaceholder')}
                className="w-full rounded-xl border border-ag-border bg-white px-3.5 py-2 font-mono text-xs text-slate-800 placeholder-slate-400 outline-none focus:border-ag-blue shadow-soft"
              />
            </div>
          </div>

          {/* Primary Base URL field for providers requiring custom endpoints */}
          {showBaseUrlInPrimary && (
            <div className="space-y-1.5">
              <label
                htmlFor="decision-base-url"
                className="block font-medium text-ag-textPrimary text-xs"
              >
                {t('settings.models.decision.baseUrlLabel')}
              </label>
              <input
                id="decision-base-url"
                type="text"
                value={baseURL}
                onChange={(e) => handleBaseUrlChange(e.target.value)}
                placeholder={
                  preset.defaultBaseURL || t('settings.models.decision.baseUrlPlaceholder')
                }
                className="w-full rounded-xl border border-ag-border bg-white px-3.5 py-2 font-mono text-xs text-slate-800 placeholder-slate-400 outline-none focus:border-ag-blue shadow-soft"
              />
              {provider === 'microsoft' && (
                <p className="text-[10.5px] text-ag-textMuted leading-relaxed">
                  {t('settings.models.decision.baseUrlRequiredHint')}
                </p>
              )}
            </div>
          )}

          {/* Credentials / Keyless Section */}
          <div className="space-y-2.5 rounded-xl border border-ag-border bg-ag-panel p-3">
            {!requiresApiKey ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <p className="text-[11px] text-ag-textMuted leading-relaxed flex-1">
                    {t('settings.models.decision.keylessHint')}
                  </p>
                  <span className="inline-flex items-center space-x-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 shrink-0">
                    <Check className="h-2.5 w-2.5" />
                    <span>{t('settings.models.decision.keylessReadyBadge')}</span>
                  </span>
                </div>
                <div className="pt-2 border-t border-ag-border">{renderOwnApiKeyInput()}</div>
              </div>
            ) : sharedKeyProvider ? (
              <>
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <label
                    htmlFor="decision-use-shared-key"
                    className="flex items-center space-x-2 cursor-pointer text-xs font-medium text-ag-textPrimary"
                  >
                    <input
                      id="decision-use-shared-key"
                      type="checkbox"
                      checked={useSharedProviderKey}
                      onChange={(e) => {
                        isDirtyRef.current = true;
                        setUseSharedProviderKey(e.target.checked);
                        setTestResult(null);
                      }}
                      className="h-3.5 w-3.5 rounded border-ag-border text-ag-primary focus:ring-ag-blue cursor-pointer"
                    />
                    <span>
                      {t('settings.models.decision.useSharedProviderKeyLabel', {
                        provider: sharedProviderName,
                      })}
                    </span>
                  </label>

                  <span
                    className={`inline-flex items-center space-x-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                      sharedProviderKeyReady
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                        : 'border-amber-200 bg-amber-50 text-amber-700'
                    }`}
                  >
                    {sharedProviderKeyReady ? (
                      <Check className="h-2.5 w-2.5" />
                    ) : (
                      <AlertTriangle className="h-2.5 w-2.5" />
                    )}
                    <span>
                      {sharedProviderKeyReady
                        ? t('settings.models.decision.sharedProviderKeyReady', {
                            provider: sharedProviderName,
                          })
                        : t('settings.models.decision.sharedProviderKeyMissing', {
                            provider: sharedProviderName,
                          })}
                    </span>
                  </span>
                </div>

                {!useSharedProviderKey && (
                  <div className="pt-2 border-t border-ag-border">{renderOwnApiKeyInput()}</div>
                )}
              </>
            ) : (
              renderOwnApiKeyInput()
            )}
          </div>

          {/* Feature Flags */}
          <div className="space-y-2">
            <div className="text-xs font-medium text-ag-textPrimary">
              {t('settings.models.decision.featuresTitle')}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label
                htmlFor="decision-feature-subagent-intent"
                className="flex items-start space-x-2.5 rounded-xl border border-ag-border bg-ag-panel p-2.5 cursor-pointer hover:border-ag-blue/40 transition-colors"
              >
                <input
                  id="decision-feature-subagent-intent"
                  type="checkbox"
                  checked={subagentIntent}
                  onChange={(e) => {
                    isDirtyRef.current = true;
                    setSubagentIntent(e.target.checked);
                  }}
                  className="mt-0.5 h-3.5 w-3.5 rounded border-ag-border text-ag-primary focus:ring-ag-blue cursor-pointer"
                />
                <div className="space-y-0.5">
                  <div className="text-xs font-medium text-ag-textPrimary">
                    {t('settings.models.decision.featureSubagentIntent')}
                  </div>
                  <p className="text-[10.5px] text-ag-textMuted leading-relaxed">
                    {t('settings.models.decision.featureSubagentIntentDesc')}
                  </p>
                </div>
              </label>

              <label
                htmlFor="decision-feature-memory-rerank"
                className="flex items-start space-x-2.5 rounded-xl border border-ag-border bg-ag-panel p-2.5 cursor-pointer hover:border-ag-blue/40 transition-colors"
              >
                <input
                  id="decision-feature-memory-rerank"
                  type="checkbox"
                  checked={memoryRerank}
                  onChange={(e) => {
                    isDirtyRef.current = true;
                    setMemoryRerank(e.target.checked);
                  }}
                  className="mt-0.5 h-3.5 w-3.5 rounded border-ag-border text-ag-primary focus:ring-ag-blue cursor-pointer"
                />
                <div className="space-y-0.5">
                  <div className="text-xs font-medium text-ag-textPrimary">
                    {t('settings.models.decision.featureMemoryRerank')}
                  </div>
                  <p className="text-[10.5px] text-ag-textMuted leading-relaxed">
                    {t('settings.models.decision.featureMemoryRerankDesc')}
                  </p>
                </div>
              </label>
            </div>
          </div>

          {/* Collapsible Advanced Parameters */}
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => setIsAdvancedOpen((prev) => !prev)}
              aria-expanded={isAdvancedOpen}
              className="inline-flex items-center space-x-1.5 text-[11px] font-medium text-ag-textMuted hover:text-ag-textPrimary transition-colors cursor-pointer"
            >
              <Sliders className="h-3 w-3" />
              <span>{t('settings.models.decision.advancedToggle')}</span>
              {isAdvancedOpen ? (
                <ChevronDown className="h-3 w-3" />
              ) : (
                <ChevronRight className="h-3 w-3" />
              )}
            </button>

            {isAdvancedOpen && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-ag-border bg-ag-panel p-3">
                {!showBaseUrlInPrimary && (
                  <div className="space-y-1">
                    <label
                      htmlFor="decision-base-url"
                      className="block text-[11px] font-medium text-ag-textPrimary"
                    >
                      {t('settings.models.decision.baseUrlLabel')}
                    </label>
                    <input
                      id="decision-base-url"
                      type="text"
                      value={baseURL}
                      onChange={(e) => handleBaseUrlChange(e.target.value)}
                      placeholder={preset.defaultBaseURL}
                      className="w-full rounded-xl border border-ag-border bg-white px-3 py-1.5 font-mono text-[11px] text-slate-800 outline-none focus:border-ag-blue shadow-soft"
                    />
                  </div>
                )}

                <div className="space-y-1">
                  <label
                    htmlFor="decision-auth-mode"
                    className="block text-[11px] font-medium text-ag-textPrimary"
                  >
                    {t('settings.models.decision.authModeLabel')}
                  </label>
                  <select
                    id="decision-auth-mode"
                    value={authMode}
                    onChange={(e) => {
                      if (!isDecisionAuthMode(e.target.value)) return;
                      isDirtyRef.current = true;
                      authModeTouchedRef.current = true;
                      setAuthMode(e.target.value);
                      setTestResult(null);
                    }}
                    className="w-full rounded-xl border border-ag-border bg-white px-3 py-1.5 text-[11px] text-slate-800 outline-none focus:border-ag-blue shadow-soft cursor-pointer"
                  >
                    {DECISION_AUTH_MODES.map((mode) => (
                      <option key={mode} value={mode}>
                        {t(`settings.models.decision.authModes.${mode}`)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="decision-timeout-ms"
                    className="block text-[11px] font-medium text-ag-textPrimary"
                  >
                    {t('settings.models.decision.timeoutLabel')}
                  </label>
                  <input
                    id="decision-timeout-ms"
                    type="number"
                    min={500}
                    max={15000}
                    step={100}
                    value={timeoutMs}
                    onChange={(e) => {
                      isDirtyRef.current = true;
                      const parsed = Number(e.target.value);
                      setTimeoutMs(Number.isFinite(parsed) ? parsed : DEFAULT_DECISION_TIMEOUT_MS);
                    }}
                    className="w-full rounded-xl border border-ag-border bg-white px-3 py-1.5 font-mono text-[11px] text-slate-800 outline-none focus:border-ag-blue shadow-soft"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="decision-min-confidence"
                    className="block text-[11px] font-medium text-ag-textPrimary"
                  >
                    {t('settings.models.decision.minConfidenceLabel')}
                  </label>
                  <input
                    id="decision-min-confidence"
                    type="number"
                    min={0.5}
                    max={0.99}
                    step={0.05}
                    value={minConfidence}
                    onChange={(e) => {
                      isDirtyRef.current = true;
                      const parsed = Number(e.target.value);
                      setMinConfidence(
                        Number.isFinite(parsed) ? parsed : DEFAULT_DECISION_MIN_CONFIDENCE,
                      );
                    }}
                    className="w-full rounded-xl border border-ag-border bg-white px-3 py-1.5 font-mono text-[11px] text-slate-800 outline-none focus:border-ag-blue shadow-soft"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Execution Statistics */}
          <DecisionModelStatsPanel
            stats={stats}
            usageSummary={usageSummary}
            isLoading={isLoadingStats}
            isResetting={isResettingStats}
            error={statsError}
            onRefresh={() => {
              void loadStats(true);
            }}
            onReset={() => {
              void handleResetStats();
            }}
          />

          {/* Feedback Banners */}
          {testResult && (
            <div
              className={`flex items-center space-x-2 rounded-xl border px-3 py-2 text-[11px] font-medium ${
                testResult.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-rose-200 bg-rose-50 text-rose-800'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
              ) : (
                <XCircle className="h-3.5 w-3.5 text-rose-600 shrink-0" />
              )}
              <span>{testResult.message}</span>
            </div>
          )}

          {saveError && (
            <div className="flex items-center space-x-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-medium text-rose-800">
              <XCircle className="h-3.5 w-3.5 text-rose-600 shrink-0" />
              <span>{saveError}</span>
            </div>
          )}

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={handleTestConnection}
              disabled={isTesting || isSaving}
              className="inline-flex items-center space-x-1.5 rounded-xl border border-ag-border bg-white px-3 py-1.5 text-[11px] font-medium text-ag-textPrimary hover:bg-ag-sidebar disabled:opacity-50 shadow-soft transition-colors cursor-pointer"
            >
              {isTesting && <Loader2 className="h-3 w-3 animate-spin" />}
              <span>
                {isTesting
                  ? t('settings.models.decision.testingButton')
                  : t('settings.models.decision.testButton')}
              </span>
            </button>

            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving || isTesting}
              className="inline-flex items-center space-x-1.5 rounded-xl bg-ag-primary px-3.5 py-1.5 text-[11px] font-semibold text-white hover:opacity-90 disabled:opacity-50 shadow-soft transition-all cursor-pointer"
            >
              {isSaving ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : saved ? (
                <Check className="h-3 w-3" />
              ) : null}
              <span>
                {isSaving
                  ? t('settings.models.decision.savingButton')
                  : saved
                    ? t('settings.models.decision.savedFeedback')
                    : t('settings.models.decision.saveButton')}
              </span>
            </button>
          </div>
      </div>
    </div>
  );
};
