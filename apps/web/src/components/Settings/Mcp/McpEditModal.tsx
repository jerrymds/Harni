import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Folder,
  Globe,
  Key,
  Lock,
  Plus,
  Server,
  Shield,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { validateAndBuildMcpServer } from './mcpValidation.js';
import { useI18n } from '../../../i18n/useI18n.js';

export interface McpOAuthEntry {
  enabled?: boolean;
  clientId?: string;
  clientSecret?: string;
  scopes?: string[];
  authorizationUrl?: string;
  tokenUrl?: string;
}

export interface McpServerEntry {
  type?: 'stdio' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  serverUrl?: string;
  headers?: Record<string, string>;
  oauth?: McpOAuthEntry;
  requiresApproval?: boolean;
  cwd?: string;
  callTimeoutMs?: number;
  disabled?: boolean;
}

interface SecretKeyValueItem {
  key: string;
  value: string;
  isSecret: boolean;
}

interface SecretKeyValueEditorProps {
  label: string;
  addLabel: string;
  emptyHint: string;
  keyPlaceholder: string;
  valuePlaceholder: string;
  showSecretTitle: string;
  hideSecretTitle: string;
  deleteTitle: string;
  items: SecretKeyValueItem[];
  onAdd: () => void;
  onUpdate: <K extends keyof SecretKeyValueItem>(
    index: number,
    field: K,
    val: SecretKeyValueItem[K],
  ) => void;
  onRemove: (index: number) => void;
}

const SecretKeyValueEditor: React.FC<SecretKeyValueEditorProps> = ({
  label,
  addLabel,
  emptyHint,
  keyPlaceholder,
  valuePlaceholder,
  showSecretTitle,
  hideSecretTitle,
  deleteTitle,
  items,
  onAdd,
  onUpdate,
  onRemove,
}) => (
  <div className="space-y-2 pt-1 border-t border-ag-border">
    <div className="flex items-center justify-between">
      <label className="font-semibold text-ag-textPrimary flex items-center space-x-1.5">
        <Key className="h-3.5 w-3.5 text-ag-primary" />
        <span>{label}</span>
      </label>
      <button
        type="button"
        onClick={onAdd}
        className="text-[11px] font-medium text-ag-primary hover:underline flex items-center space-x-1 cursor-pointer"
      >
        <Plus className="h-3.5 w-3.5" />
        <span>{addLabel}</span>
      </button>
    </div>

    {items.length === 0 ? (
      <p className="text-[11px] text-ag-textMuted py-1">{emptyHint}</p>
    ) : (
      <div className="space-y-2">
        {items.map((item, idx) => (
          <div key={idx} className="flex items-center space-x-2">
            <input
              type="text"
              value={item.key}
              onChange={(e) => onUpdate(idx, 'key', e.target.value)}
              placeholder={keyPlaceholder}
              className="w-1/3 px-3 py-2 rounded-2xl border border-ag-border bg-ag-panel text-ag-textPrimary font-mono outline-none focus:border-ag-primary shadow-soft"
            />
            <div className="relative flex-1">
              <input
                type={item.isSecret ? 'password' : 'text'}
                value={item.value}
                onChange={(e) => onUpdate(idx, 'value', e.target.value)}
                placeholder={valuePlaceholder}
                className="w-full pl-3 pr-8 py-2 rounded-2xl border border-ag-border bg-ag-panel text-ag-textPrimary font-mono outline-none focus:border-ag-primary shadow-soft"
              />
              <button
                type="button"
                onClick={() => onUpdate(idx, 'isSecret', !item.isSecret)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ag-textMuted hover:text-ag-textPrimary cursor-pointer"
                title={item.isSecret ? showSecretTitle : hideSecretTitle}
              >
                {item.isSecret ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
            <button
              type="button"
              onClick={() => onRemove(idx)}
              className="p-2 text-ag-textMuted hover:text-rose-500 rounded-xl hover:bg-rose-50 transition-colors cursor-pointer"
              title={deleteTitle}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    )}
  </div>
);

interface McpEditModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (id: string, config: McpServerEntry, isEditing: boolean, oldId?: string) => void;
  initialData?: { id: string; config: McpServerEntry; envDescriptions?: Record<string, string> } | null;
  existingIds: string[];
}

export const McpEditModal: React.FC<McpEditModalProps> = ({
  isOpen,
  onClose,
  onSave,
  initialData,
  existingIds,
}) => {
  const { t } = useI18n();
  const isEditing = Boolean(initialData?.id);
  const oldId = initialData?.id;

  const [id, setId] = useState('');
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio');
  const [command, setCommand] = useState('npx');
  const [args, setArgs] = useState<string[]>([]);
  const [argInput, setArgInput] = useState('');
  const [serverUrl, setServerUrl] = useState('');
  const [cwd, setCwd] = useState('');
  const [requiresApproval, setRequiresApproval] = useState(true);
  const [envList, setEnvList] = useState<SecretKeyValueItem[]>([]);
  const [headerList, setHeaderList] = useState<SecretKeyValueItem[]>([]);
  const [oauthEnabled, setOauthEnabled] = useState(false);
  const [oauthClientId, setOauthClientId] = useState('');
  const [oauthClientSecret, setOauthClientSecret] = useState('');
  const [showOauthSecret, setShowOauthSecret] = useState(false);
  const [oauthScopes, setOauthScopes] = useState('');
  const [showOauthAdvanced, setShowOauthAdvanced] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;

    if (initialData) {
      setId(initialData.id || '');
      const cfg = initialData.config;
      const isHttp = cfg.type === 'http' || Boolean((cfg.url || cfg.serverUrl) && !cfg.command);
      if (isHttp) {
        setTransport('http');
        setServerUrl(cfg.url || cfg.serverUrl || '');
        setCommand('npx');
        setArgs([]);
        setCwd('');
      } else {
        setTransport('stdio');
        setCommand(cfg.command || 'npx');
        setArgs(Array.isArray(cfg.args) ? [...cfg.args] : []);
        setCwd(cfg.cwd || '');
        setServerUrl('');
      }
      setRequiresApproval(cfg.requiresApproval ?? true);

      // Populate Env List
      if (cfg.env && typeof cfg.env === 'object') {
        const envEntries = Object.entries(cfg.env).map(([k, v]) => ({
          key: k,
          value: String(v),
          isSecret: true,
        }));
        setEnvList(envEntries);
      } else {
        setEnvList([]);
      }

      // Populate Headers List
      if (cfg.headers && typeof cfg.headers === 'object') {
        const headerEntries = Object.entries(cfg.headers).map(([k, v]) => ({
          key: k,
          value: String(v),
          isSecret: /auth|token|key|secret/i.test(k),
        }));
        setHeaderList(headerEntries);
      } else {
        setHeaderList([]);
      }

      // Populate OAuth fields
      const hasOAuth = Boolean(cfg.oauth?.enabled || cfg.oauth?.clientId || cfg.oauth?.authorizationUrl);
      setOauthEnabled(hasOAuth);
      setOauthClientId(cfg.oauth?.clientId || '');
      setOauthClientSecret(cfg.oauth?.clientSecret || '');
      setShowOauthSecret(false);
      setOauthScopes(Array.isArray(cfg.oauth?.scopes) ? cfg.oauth.scopes.join(', ') : '');
      setShowOauthAdvanced(
        Boolean(cfg.oauth?.clientId || cfg.oauth?.clientSecret || (cfg.oauth?.scopes && cfg.oauth.scopes.length > 0)),
      );
    } else {
      // Defaults for new server
      setId('');
      setTransport('stdio');
      setCommand('npx');
      setArgs([]);
      setArgInput('');
      setServerUrl('');
      setCwd('');
      setRequiresApproval(true);
      setEnvList([]);
      setHeaderList([]);
      setOauthEnabled(false);
      setOauthClientId('');
      setOauthClientSecret('');
      setShowOauthSecret(false);
      setOauthScopes('');
      setShowOauthAdvanced(false);
    }
    setError(null);
  }, [isOpen, initialData]);

  if (!isOpen) return null;

  const handleAddArg = () => {
    const trimmed = argInput.trim();
    if (!trimmed) return;
    // Support pasting multiple space-separated arguments if they start with '-' or are commands
    setArgs([...args, trimmed]);
    setArgInput('');
  };

  const handleRemoveArg = (index: number) => {
    setArgs(args.filter((_, i) => i !== index));
  };

  const handleAddEnv = () => {
    setEnvList([...envList, { key: '', value: '', isSecret: true }]);
  };

  const handleUpdateEnv = <K extends keyof SecretKeyValueItem>(
    index: number,
    field: K,
    val: SecretKeyValueItem[K],
  ) => {
    const next = [...envList];
    next[index] = { ...next[index], [field]: val };
    setEnvList(next);
  };

  const handleRemoveEnv = (index: number) => {
    setEnvList(envList.filter((_, i) => i !== index));
  };

  const handleAddHeader = () => {
    setHeaderList([...headerList, { key: '', value: '', isSecret: false }]);
  };

  const handleUpdateHeader = <K extends keyof SecretKeyValueItem>(
    index: number,
    field: K,
    val: SecretKeyValueItem[K],
  ) => {
    const next = [...headerList];
    next[index] = { ...next[index], [field]: val };
    setHeaderList(next);
  };

  const handleRemoveHeader = (index: number) => {
    setHeaderList(headerList.filter((_, i) => i !== index));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const result = validateAndBuildMcpServer({
      id,
      isEditing,
      oldId,
      existingIds,
      transport,
      command,
      args,
      serverUrl,
      cwd,
      requiresApproval,
      disabled: initialData?.config.disabled,
      envList,
      headerList,
      oauth: {
        enabled: oauthEnabled,
        clientId: oauthClientId,
        clientSecret: oauthClientSecret,
        scopes: oauthScopes,
      },
    });

    if (!result.isValid || !result.cleanId || !result.config) {
      setError(result.error || t('mcp.validation.invalidConfigFallback'));
      return;
    }

    onSave(result.cleanId, result.config, isEditing, oldId);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="relative w-full max-w-xl bg-ag-surface border border-ag-border rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4.5 border-b border-ag-border flex items-center justify-between bg-ag-panel">
          <div className="flex items-center space-x-2.5">
            <div className="h-9 w-9 rounded-2xl bg-ag-primary/10 text-ag-primary flex items-center justify-center border border-ag-primary/20">
              <Server className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-ag-textPrimary">
                {isEditing ? t('mcp.editModal.editTitle', { id: id || oldId || '' }) : t('mcp.editModal.addTitle')}
              </h3>
              <p className="text-[11px] text-ag-textMuted mt-0.5">
                {t('mcp.editModal.subtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-ag-textMuted hover:text-ag-textPrimary hover:bg-ag-surface transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Content Form */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-5 custom-scrollbar text-xs">
          {error && (
            <div className="flex items-center space-x-2 p-3 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs animate-in shake">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Server ID & Transport Type */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="font-semibold text-ag-textPrimary flex items-center space-x-1.5">
                <span>{t('mcp.editModal.idLabel')}</span>
                <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                required
                value={id}
                onChange={(e) => {
                  setId(e.target.value);
                  setError(null);
                }}
                placeholder={t('mcp.editModal.idPlaceholder')}
                className="w-full px-3.5 py-2.5 rounded-2xl border border-ag-border bg-ag-panel text-ag-textPrimary font-mono outline-none focus:border-ag-primary shadow-soft"
              />
            </div>

            <div className="space-y-1.5">
              <label className="font-semibold text-ag-textPrimary">{t('mcp.editModal.transportLabel')}</label>
              <div className="flex rounded-2xl border border-ag-border p-1 bg-ag-panel shadow-soft">
                <button
                  type="button"
                  onClick={() => setTransport('stdio')}
                  className={`flex-1 py-1.5 rounded-xl text-center font-medium transition-all cursor-pointer ${
                    transport === 'stdio'
                      ? 'bg-ag-primary text-white shadow-sm'
                      : 'text-ag-textSecondary hover:text-ag-textPrimary'
                  }`}
                >
                  {t('mcp.editModal.transportStdio')}
                </button>
                <button
                  type="button"
                  onClick={() => setTransport('http')}
                  className={`flex-1 py-1.5 rounded-xl text-center font-medium transition-all cursor-pointer ${
                    transport === 'http'
                      ? 'bg-ag-primary text-white shadow-sm'
                      : 'text-ag-textSecondary hover:text-ag-textPrimary'
                  }`}
                >
                  {t('mcp.editModal.transportHttp')}
                </button>
              </div>
            </div>
          </div>

          {/* Stdio Form */}
          {transport === 'stdio' && (
            <>
              {/* Command */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="font-semibold text-ag-textPrimary flex items-center space-x-1.5">
                    <Terminal className="h-3.5 w-3.5 text-ag-primary" />
                    <span>{t('mcp.editModal.commandLabel')}</span>
                    <span className="text-rose-500">*</span>
                  </label>
                  <div className="flex items-center space-x-1 text-[10px]">
                    <span className="text-ag-textMuted">{t('mcp.editModal.quickPick')}</span>
                    {['npx', 'uvx', 'python', 'node', 'docker'].map((cmd) => (
                      <button
                        key={cmd}
                        type="button"
                        onClick={() => setCommand(cmd)}
                        className={`px-1.5 py-0.5 rounded-md border font-mono transition-colors cursor-pointer ${
                          command === cmd
                            ? 'bg-ag-primary text-white border-ag-primary'
                            : 'bg-ag-panel border-ag-border text-ag-textSecondary hover:text-ag-textPrimary'
                        }`}
                      >
                        {cmd}
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  type="text"
                  required
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder={t('mcp.editModal.commandPlaceholder')}
                  className="w-full px-3.5 py-2.5 rounded-2xl border border-ag-border bg-ag-panel text-ag-textPrimary font-mono outline-none focus:border-ag-primary shadow-soft"
                />
              </div>

              {/* Arguments */}
              <div className="space-y-2">
                <label className="font-semibold text-ag-textPrimary flex items-center space-x-1.5">
                  <span>{t('mcp.editModal.argsLabel')}</span>
                </label>

                {args.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 p-2.5 rounded-2xl border border-ag-border bg-ag-panel/50">
                    {args.map((arg, idx) => (
                      <span
                        key={idx}
                        className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-xl bg-ag-surface border border-ag-border text-[11px] font-mono text-ag-textPrimary shadow-sm"
                      >
                        <span>{arg}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveArg(idx)}
                          className="text-ag-textMuted hover:text-rose-500 transition-colors cursor-pointer"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex items-center space-x-2">
                  <input
                    type="text"
                    value={argInput}
                    onChange={(e) => setArgInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddArg();
                      }
                    }}
                    placeholder={t('mcp.editModal.argPlaceholder')}
                    className="flex-1 px-3.5 py-2 rounded-2xl border border-ag-border bg-ag-panel text-ag-textPrimary font-mono outline-none focus:border-ag-primary shadow-soft"
                  />
                  <button
                    type="button"
                    onClick={handleAddArg}
                    className="px-3.5 py-2 rounded-2xl border border-ag-border bg-ag-surface hover:bg-ag-panel text-ag-textPrimary font-medium flex items-center space-x-1 cursor-pointer transition-colors shadow-soft"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{t('mcp.editModal.addArg')}</span>
                  </button>
                </div>
              </div>

              {/* Working Directory */}
              <div className="space-y-1.5">
                <label className="font-semibold text-ag-textPrimary flex items-center space-x-1.5">
                  <Folder className="h-3.5 w-3.5 text-ag-primary" />
                  <span>{t('mcp.editModal.cwdLabel')}</span>
                </label>
                <input
                  type="text"
                  value={cwd}
                  onChange={(e) => setCwd(e.target.value)}
                  placeholder={t('mcp.editModal.cwdPlaceholder')}
                  className="w-full px-3.5 py-2.5 rounded-2xl border border-ag-border bg-ag-panel text-ag-textPrimary font-mono outline-none focus:border-ag-primary shadow-soft"
                />
              </div>

              {/* Environment Variables */}
              <SecretKeyValueEditor
                label={t('mcp.editModal.envLabel')}
                addLabel={t('mcp.editModal.addEnv')}
                emptyHint={t('mcp.editModal.noEnvHint')}
                keyPlaceholder={t('mcp.editModal.envKeyPlaceholder')}
                valuePlaceholder={t('mcp.editModal.envValuePlaceholder')}
                showSecretTitle={t('mcp.editModal.showSecret')}
                hideSecretTitle={t('mcp.editModal.hideSecret')}
                deleteTitle={t('mcp.editModal.deleteEnvTitle')}
                items={envList}
                onAdd={handleAddEnv}
                onUpdate={handleUpdateEnv}
                onRemove={handleRemoveEnv}
              />
            </>
          )}

          {/* Streamable HTTP Form */}
          {transport === 'http' && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="font-semibold text-ag-textPrimary flex items-center space-x-1.5">
                  <Globe className="h-3.5 w-3.5 text-ag-primary" />
                  <span>{t('mcp.editModal.httpUrlLabel')}</span>
                  <span className="text-rose-500">*</span>
                </label>
                <input
                  type="url"
                  required
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder={t('mcp.editModal.httpUrlPlaceholder')}
                  className="w-full px-3.5 py-2.5 rounded-2xl border border-ag-border bg-ag-panel text-ag-textPrimary font-mono outline-none focus:border-ag-primary shadow-soft"
                />
              </div>

              {/* Custom HTTP Headers */}
              <SecretKeyValueEditor
                label={t('mcp.editModal.headersLabel')}
                addLabel={t('mcp.editModal.addHeader')}
                emptyHint={t('mcp.editModal.noHeadersHint')}
                keyPlaceholder={t('mcp.editModal.headerKeyPlaceholder')}
                valuePlaceholder={t('mcp.editModal.headerValuePlaceholder')}
                showSecretTitle={t('mcp.editModal.showSecret')}
                hideSecretTitle={t('mcp.editModal.hideSecret')}
                deleteTitle={t('mcp.editModal.deleteEnvTitle')}
                items={headerList}
                onAdd={handleAddHeader}
                onUpdate={handleUpdateHeader}
                onRemove={handleRemoveHeader}
              />

              {/* OAuth 2.1 Advanced Settings */}
              <div className="rounded-2xl border border-ag-border bg-ag-panel/40 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowOauthAdvanced((prev) => !prev)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between text-left hover:bg-ag-panel/70 transition-colors cursor-pointer"
                >
                  <div className="flex items-center space-x-2">
                    <Lock className="h-3.5 w-3.5 text-ag-primary" />
                    <span className="font-semibold text-ag-textPrimary">
                      {t('mcp.editModal.oauthSectionTitle')}
                    </span>
                  </div>
                  {showOauthAdvanced ? (
                    <ChevronUp className="h-4 w-4 text-ag-textMuted" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-ag-textMuted" />
                  )}
                </button>

                {showOauthAdvanced && (
                  <div className="px-3.5 pb-3.5 pt-2 border-t border-ag-border space-y-3">
                    <p className="text-[11px] text-ag-textMuted leading-relaxed">
                      {t('mcp.editModal.oauthSectionHint')}
                    </p>

                    <label className="flex items-center space-x-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={oauthEnabled}
                        onChange={(e) => setOauthEnabled(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-ag-border text-ag-primary focus:ring-ag-primary cursor-pointer"
                      />
                      <span className="text-[11.5px] font-medium text-ag-textPrimary">
                        {t('mcp.editModal.oauthEnableToggle')}
                      </span>
                    </label>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-ag-textSecondary block">
                          {t('mcp.editModal.oauthClientIdLabel')}
                        </label>
                        <input
                          type="text"
                          value={oauthClientId}
                          onChange={(e) => setOauthClientId(e.target.value)}
                          placeholder={t('mcp.editModal.oauthClientIdPlaceholder')}
                          className="w-full px-3 py-2 rounded-2xl border border-ag-border bg-ag-panel text-ag-textPrimary font-mono outline-none focus:border-ag-primary shadow-soft"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-ag-textSecondary block">
                          {t('mcp.editModal.oauthClientSecretLabel')}
                        </label>
                        <div className="relative">
                          <input
                            type={showOauthSecret ? 'text' : 'password'}
                            value={oauthClientSecret}
                            onChange={(e) => setOauthClientSecret(e.target.value)}
                            placeholder={t('mcp.editModal.oauthClientSecretPlaceholder')}
                            className="w-full pl-3 pr-8 py-2 rounded-2xl border border-ag-border bg-ag-panel text-ag-textPrimary font-mono outline-none focus:border-ag-primary shadow-soft"
                          />
                          <button
                            type="button"
                            onClick={() => setShowOauthSecret((prev) => !prev)}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ag-textMuted hover:text-ag-textPrimary cursor-pointer"
                            title={showOauthSecret ? t('mcp.editModal.hideSecret') : t('mcp.editModal.showSecret')}
                          >
                            {showOauthSecret ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-ag-textSecondary block">
                        {t('mcp.editModal.oauthScopesLabel')}
                      </label>
                      <input
                        type="text"
                        value={oauthScopes}
                        onChange={(e) => setOauthScopes(e.target.value)}
                        placeholder={t('mcp.editModal.oauthScopesPlaceholder')}
                        className="w-full px-3 py-2 rounded-2xl border border-ag-border bg-ag-panel text-ag-textPrimary font-mono outline-none focus:border-ag-primary shadow-soft"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Security & Approval Option */}
          <div className="pt-2 border-t border-ag-border">
            <label className="flex items-center space-x-3 cursor-pointer p-3 rounded-2xl border border-ag-border bg-ag-panel/50 hover:bg-ag-panel transition-colors">
              <input
                type="checkbox"
                checked={requiresApproval}
                onChange={(e) => setRequiresApproval(e.target.checked)}
                className="h-4 w-4 rounded border-ag-border text-ag-primary focus:ring-ag-primary cursor-pointer"
              />
              <div className="flex-1">
                <div className="flex items-center space-x-1.5 font-medium text-ag-textPrimary">
                  <Shield className="h-3.5 w-3.5 text-ag-primary" />
                  <span>{t('mcp.editModal.approvalTitle')}</span>
                </div>
                <p className="text-[10.5px] text-ag-textMuted mt-0.5">
                  {t('mcp.editModal.approvalDesc')}
                </p>
              </div>
            </label>
          </div>

          {/* Footer Buttons */}
          <div className="flex items-center justify-end space-x-2.5 pt-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-2xl border border-ag-border text-ag-textSecondary hover:bg-ag-panel font-medium transition-colors cursor-pointer"
            >
              {t('mcp.editModal.cancel')}
            </button>
            <button
              type="submit"
              className="px-5 py-2 rounded-2xl bg-ag-primary text-white font-medium hover:opacity-90 shadow-soft transition-all cursor-pointer"
            >
              {isEditing ? t('mcp.editModal.saveChanges') : t('mcp.editModal.createServer')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
