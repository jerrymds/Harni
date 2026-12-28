import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Loader2,
  Lock,
  Shield,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  createDefaultOsSandboxConfig,
  isOsSandboxNetworkMode,
  isOsSandboxUnavailableBehavior,
  type NormalizedOsSandboxConfig,
  type OsSandboxCapabilities,
  type OsSandboxNetworkMode,
  type OsSandboxStatusResponse,
  type OsSandboxUnavailableBehavior,
} from '@harni/types';
import { useI18n } from '../../../i18n/useI18n.js';
import { apiFetch } from '../../../store/utils.js';

const DEFAULT_CAPABILITIES: OsSandboxCapabilities = {
  platform: 'win32',
  supported: false,
  backend: 'none',
  networkAllowlistSupported: false,
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOsSandboxStatusResponse(value: unknown): value is OsSandboxStatusResponse {
  if (!isPlainRecord(value)) return false;
  if (!isPlainRecord(value.config) || !isPlainRecord(value.capabilities)) return false;
  return (
    typeof value.config.enabled === 'boolean' &&
    typeof value.capabilities.platform === 'string' &&
    typeof value.capabilities.supported === 'boolean' &&
    typeof value.capabilities.backend === 'string'
  );
}

function parseLinesToArray(raw: string, allowComma = false): string[] {
  const parts = allowComma ? raw.split(/[\r\n,]+/) : raw.split(/\r?\n/);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export const OsSandboxSection: React.FC = () => {
  const { t } = useI18n();
  const [config, setConfig] = useState<NormalizedOsSandboxConfig>(() =>
    createDefaultOsSandboxConfig(),
  );
  const [capabilities, setCapabilities] = useState<OsSandboxCapabilities>(DEFAULT_CAPABILITIES);
  const [domainsText, setDomainsText] = useState('');
  const [writablePathsText, setWritablePathsText] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const mountedRef = useRef(true);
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

  const applyStatus = (status: OsSandboxStatusResponse) => {
    setConfig(status.config);
    setCapabilities(status.capabilities);
    setDomainsText((status.config.allowedDomains ?? []).join('\n'));
    setWritablePathsText((status.config.additionalWritablePaths ?? []).join('\n'));
  };

  useEffect(() => {
    let active = true;
    const loadStatus = async () => {
      setIsLoading(true);
      setErrorMsg(null);
      try {
        const res = await apiFetch('/api/sandbox/status');
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        const json: unknown = await res.json();
        if (!isOsSandboxStatusResponse(json)) {
          throw new Error('Unexpected sandbox status response');
        }
        if (active) {
          applyStatus(json);
        }
      } catch (err: unknown) {
        if (active) {
          const msg = err instanceof Error ? err.message : String(err);
          setErrorMsg(t('settings.tools.osSandbox.loadError', { error: msg }));
        }
      } finally {
        if (active) {
          setIsLoading(false);
        }
      }
    };
    void loadStatus();
    return () => {
      active = false;
    };
  }, [t]);

  const backendLabel =
    capabilities.backend === 'bubblewrap'
      ? t('settings.tools.osSandbox.backendBubblewrap')
      : capabilities.backend === 'seatbelt'
        ? t('settings.tools.osSandbox.backendSeatbelt')
        : t('settings.tools.osSandbox.backendNone');

  const isToggleDisabled = isLoading || (!capabilities.supported && !config.enabled);
  const showControls = capabilities.supported || config.enabled;

  const handleSave = async () => {
    setIsSaving(true);
    setSavedNotice(false);
    setErrorMsg(null);
    try {
      const payload = {
        enabled: config.enabled,
        backend: config.backend,
        onUnavailable: config.onUnavailable,
        networkMode: config.networkMode,
        allowedDomains: parseLinesToArray(domainsText, true),
        allowLocalhostNetwork: config.allowLocalhostNetwork,
        additionalWritablePaths: parseLinesToArray(writablePathsText, false),
        deniedReadPaths: config.deniedReadPaths,
        denyDefaultSensitiveReadPaths: config.denyDefaultSensitiveReadPaths,
        isolateTmp: config.isolateTmp,
      };
      const res = await apiFetch('/api/sandbox/config', {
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
      if (isOsSandboxStatusResponse(json) && mountedRef.current) {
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
        setErrorMsg(t('settings.tools.osSandbox.saveError', { error: msg }));
      }
    } finally {
      if (mountedRef.current) {
        setIsSaving(false);
      }
    }
  };

  return (
    <div
      data-testid="os-sandbox-section"
      className={`space-y-3 p-4 rounded-2xl border transition-all ${
        config.enabled && capabilities.supported
          ? 'border-emerald-200 bg-emerald-50/40'
          : !isLoading && !capabilities.supported
            ? 'border-amber-200 bg-amber-50/40'
            : 'border-ag-border bg-ag-sidebar/30'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start space-x-2.5 min-w-0">
          <div
            className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border ${
              config.enabled && capabilities.supported
                ? 'border-emerald-200 bg-emerald-100 text-emerald-700'
                : !isLoading && !capabilities.supported
                  ? 'border-amber-200 bg-amber-100 text-amber-700'
                  : 'border-slate-200 bg-white text-slate-600'
            }`}
          >
            {config.enabled && capabilities.supported ? (
              <ShieldCheck className="h-4 w-4" />
            ) : !isLoading && !capabilities.supported ? (
              <ShieldAlert className="h-4 w-4" />
            ) : (
              <Shield className="h-4 w-4" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-800 text-[12.5px]">
                {t('settings.tools.osSandbox.title')}
              </span>
              {!isLoading && (
                <span
                  data-testid="os-sandbox-status-badge"
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                    config.enabled && capabilities.supported
                      ? 'border-emerald-200 bg-emerald-100 text-emerald-800'
                      : capabilities.supported
                        ? 'border-slate-200 bg-white text-slate-600'
                        : 'border-amber-300 bg-amber-100 text-amber-800'
                  }`}
                >
                  {config.enabled && capabilities.supported ? (
                    <>
                      <Lock className="h-2.5 w-2.5" />
                      {t('settings.tools.osSandbox.statusActive', { backend: backendLabel })}
                    </>
                  ) : capabilities.supported ? (
                    t('settings.tools.osSandbox.statusReady', { backend: backendLabel })
                  ) : (
                    t('settings.tools.osSandbox.statusUnsupported', {
                      platform: capabilities.platform,
                    })
                  )}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
              {t('settings.tools.osSandbox.subtitle')}
            </p>
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={config.enabled}
          aria-label={t('settings.tools.osSandbox.enableToggleAria')}
          disabled={isToggleDisabled}
          onClick={() =>
            setConfig((prev) => ({
              ...prev,
              enabled: !prev.enabled,
            }))
          }
          className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 ${
            isToggleDisabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
          } ${config.enabled ? 'bg-emerald-600' : 'bg-slate-300'}`}
        >
          <span
            className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200 ${
              config.enabled ? 'translate-x-5' : 'translate-x-0'
            }`}
          />
        </button>
      </div>

      {!isLoading && !capabilities.supported && (
        <div
          data-testid="os-sandbox-unsupported-banner"
          className="flex items-start space-x-2 rounded-xl border border-amber-300/80 bg-amber-50 p-3 text-[11px] text-amber-900"
        >
          <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold">{t('settings.tools.osSandbox.unsupportedBannerTitle')}</p>
            <p className="text-amber-800 leading-relaxed">
              {capabilities.platform === 'win32'
                ? t('settings.tools.osSandbox.unsupportedWindowsHint')
                : capabilities.unavailableReason}
            </p>
            {capabilities.platform === 'win32' && capabilities.unavailableReason && (
              <p className="font-mono text-[10px] text-amber-700/90">
                {capabilities.unavailableReason}
              </p>
            )}
          </div>
        </div>
      )}

      {showControls && (
        <div className="space-y-3 pt-2 border-t border-slate-200/70">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-slate-700">
                {t('settings.tools.osSandbox.networkModeLabel')}
              </span>
              <select
                value={config.networkMode}
                aria-label={t('settings.tools.osSandbox.networkModeLabel')}
                onChange={(e) => {
                  const val = e.target.value;
                  if (isOsSandboxNetworkMode(val)) {
                    setConfig((prev) => ({
                      ...prev,
                      networkMode: val as OsSandboxNetworkMode,
                    }));
                  }
                }}
                className="w-full rounded-xl border border-ag-border bg-white px-3 py-1.5 text-xs text-slate-800 outline-none focus:border-ag-blue shadow-soft"
              >
                <option value="disabled">
                  {t('settings.tools.osSandbox.networkModes.disabled')}
                </option>
                <option value="allowlist">
                  {t('settings.tools.osSandbox.networkModes.allowlist')}
                </option>
                <option value="unrestricted">
                  {t('settings.tools.osSandbox.networkModes.unrestricted')}
                </option>
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-slate-700">
                {t('settings.tools.osSandbox.onUnavailableLabel')}
              </span>
              <select
                value={config.onUnavailable}
                aria-label={t('settings.tools.osSandbox.onUnavailableLabel')}
                onChange={(e) => {
                  const val = e.target.value;
                  if (isOsSandboxUnavailableBehavior(val)) {
                    setConfig((prev) => ({
                      ...prev,
                      onUnavailable: val as OsSandboxUnavailableBehavior,
                    }));
                  }
                }}
                className="w-full rounded-xl border border-ag-border bg-white px-3 py-1.5 text-xs text-slate-800 outline-none focus:border-ag-blue shadow-soft"
              >
                <option value="fail">
                  {t('settings.tools.osSandbox.onUnavailableOptions.fail')}
                </option>
                <option value="unsandboxed">
                  {t('settings.tools.osSandbox.onUnavailableOptions.unsandboxed')}
                </option>
              </select>
            </label>
          </div>

          {config.networkMode === 'allowlist' && (
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-slate-700">
                {t('settings.tools.osSandbox.allowedDomainsLabel')}
              </span>
              <textarea
                rows={3}
                value={domainsText}
                aria-label={t('settings.tools.osSandbox.allowedDomainsLabel')}
                onChange={(e) => setDomainsText(e.target.value)}
                placeholder={t('settings.tools.osSandbox.allowedDomainsPlaceholder')}
                className="w-full rounded-xl border border-ag-border bg-white px-3 py-2 font-mono text-[11px] text-slate-800 placeholder-slate-400 outline-none focus:border-ag-blue shadow-soft"
              />
              <p className="text-[10.5px] text-slate-500">
                {t('settings.tools.osSandbox.allowedDomainsHint')}
              </p>
            </label>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label className="flex items-start space-x-2 rounded-xl border border-ag-border bg-white p-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={config.allowLocalhostNetwork}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    allowLocalhostNetwork: e.target.checked,
                  }))
                }
                className="mt-0.5 rounded border-slate-300 text-ag-blue focus:ring-ag-blue"
              />
              <div className="text-[11px]">
                <div className="font-medium text-slate-800">
                  {t('settings.tools.osSandbox.allowLocalhostLabel')}
                </div>
                <div className="text-[10px] text-slate-500 leading-snug mt-0.5">
                  {t('settings.tools.osSandbox.allowLocalhostDesc')}
                </div>
              </div>
            </label>

            <label className="flex items-start space-x-2 rounded-xl border border-ag-border bg-white p-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={config.denyDefaultSensitiveReadPaths}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    denyDefaultSensitiveReadPaths: e.target.checked,
                  }))
                }
                className="mt-0.5 rounded border-slate-300 text-ag-blue focus:ring-ag-blue"
              />
              <div className="text-[11px]">
                <div className="font-medium text-slate-800">
                  {t('settings.tools.osSandbox.denySensitiveReadsLabel')}
                </div>
                <div className="text-[10px] text-slate-500 leading-snug mt-0.5">
                  {t('settings.tools.osSandbox.denySensitiveReadsDesc')}
                </div>
              </div>
            </label>

            <label className="flex items-start space-x-2 rounded-xl border border-ag-border bg-white p-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={config.isolateTmp}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    isolateTmp: e.target.checked,
                  }))
                }
                className="mt-0.5 rounded border-slate-300 text-ag-blue focus:ring-ag-blue"
              />
              <div className="text-[11px]">
                <div className="font-medium text-slate-800">
                  {t('settings.tools.osSandbox.isolateTmpLabel')}
                </div>
                <div className="text-[10px] text-slate-500 leading-snug mt-0.5">
                  {t('settings.tools.osSandbox.isolateTmpDesc')}
                </div>
              </div>
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-slate-700">
              {t('settings.tools.osSandbox.additionalWritablePathsLabel')}
            </span>
            <textarea
              rows={2}
              value={writablePathsText}
              aria-label={t('settings.tools.osSandbox.additionalWritablePathsLabel')}
              onChange={(e) => setWritablePathsText(e.target.value)}
              placeholder={t('settings.tools.osSandbox.additionalWritablePathsPlaceholder')}
              className="w-full rounded-xl border border-ag-border bg-white px-3 py-2 font-mono text-[11px] text-slate-800 placeholder-slate-400 outline-none focus:border-ag-blue shadow-soft"
            />
            <p className="text-[10.5px] text-slate-500">
              {t('settings.tools.osSandbox.additionalWritablePathsHint')}
            </p>
          </label>

          <div className="flex items-center justify-end gap-2">
            {savedNotice && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                <Check className="h-3.5 w-3.5" />
                {t('settings.tools.osSandbox.savedFeedback')}
              </span>
            )}
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={isSaving || isLoading}
              className="inline-flex items-center gap-1.5 rounded-xl bg-ag-blue px-3.5 py-1.5 text-xs font-medium text-white shadow-soft hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50"
            >
              {isSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>
                {isSaving
                  ? t('settings.tools.osSandbox.savingButton')
                  : t('settings.tools.osSandbox.saveButton')}
              </span>
            </button>
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700">
          {errorMsg}
        </div>
      )}
    </div>
  );
};
