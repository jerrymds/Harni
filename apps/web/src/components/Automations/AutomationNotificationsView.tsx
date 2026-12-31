import React, { useEffect, useState } from 'react';
import { Bell, Kanban, Lock, Plus, Send, ShieldCheck, Trash2 } from 'lucide-react';
import {
  AUTOMATION_NOTIFICATION_EVENTS,
  type AutomationNotificationEventType,
} from '@harni/types';
import { useI18n } from '../../i18n/useI18n.js';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';

export const AutomationNotificationsView: React.FC = () => {
  const { t } = useI18n();
  const {
    settings,
    deliveries,
    boardStatus,
    boardCatalog,
    fetchSettings,
    updateSettings,
    createWebhook,
    updateWebhook,
    deleteWebhook,
    testWebhook,
    fetchDeliveries,
    fetchBoardStatus,
    updateBoardConfig,
    discoverBoard,
  } = useAgentStore(
    useShallow((s) => ({
      settings: s.automationNotificationSettings,
      deliveries: s.automationNotificationDeliveries,
      boardStatus: s.automationAgentBoardStatus,
      boardCatalog: s.automationAgentBoardCatalog,
      fetchSettings: s.fetchAutomationNotificationSettings,
      updateSettings: s.updateAutomationNotificationSettings,
      createWebhook: s.createAutomationWebhook,
      updateWebhook: s.updateAutomationWebhook,
      deleteWebhook: s.deleteAutomationWebhook,
      testWebhook: s.testAutomationWebhook,
      fetchDeliveries: s.fetchAutomationNotificationDeliveries,
      fetchBoardStatus: s.fetchAutomationAgentBoardStatus,
      updateBoardConfig: s.updateAutomationAgentBoardConfig,
      discoverBoard: s.discoverAutomationAgentBoard,
    })),
  );

  const [browserPermission, setBrowserPermission] = useState<string>(() =>
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
  );
  const [whName, setWhName] = useState('');
  const [whUrl, setWhUrl] = useState('');
  const [whSecret, setWhSecret] = useState('');
  const [whMaxRetries, setWhMaxRetries] = useState(3);
  const [whEvents, setWhEvents] = useState<AutomationNotificationEventType[]>([
    ...AUTOMATION_NOTIFICATION_EVENTS,
  ]);
  const [boardEndpoint, setBoardEndpoint] = useState('');
  const [boardToken, setBoardToken] = useState('');

  useEffect(() => {
    void fetchSettings();
    void fetchDeliveries();
    void fetchBoardStatus();
  }, [fetchSettings, fetchDeliveries, fetchBoardStatus]);

  useEffect(() => {
    if (boardStatus?.defaultEndpointUrl && !boardEndpoint) {
      setBoardEndpoint(boardStatus.defaultEndpointUrl);
    }
  }, [boardStatus?.defaultEndpointUrl, boardEndpoint]);

  const toggleDesktopEvent = (event: AutomationNotificationEventType) => {
    if (!settings) return;
    const next = settings.desktopEvents.includes(event)
      ? settings.desktopEvents.filter((e) => e !== event)
      : [...settings.desktopEvents, event];
    void updateSettings({ desktopEvents: next });
  };

  const toggleWhEvent = (event: AutomationNotificationEventType) => {
    setWhEvents((prev) =>
      prev.includes(event) ? prev.filter((e) => e !== event) : [...prev, event],
    );
  };

  const handleRequestPermission = async () => {
    if (typeof Notification === 'undefined' || !Notification.requestPermission) return;
    const res = await Notification.requestPermission();
    setBrowserPermission(res);
  };

  const handleAddWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!whName.trim() || !whUrl.trim()) return;
    const created = await createWebhook({
      name: whName.trim(),
      url: whUrl.trim(),
      enabled: true,
      events: whEvents,
      maxRetries: Math.max(0, Math.min(5, Math.round(whMaxRetries))),
      ...(whSecret.trim() ? { secret: whSecret.trim() } : {}),
    });
    if (created) {
      setWhName('');
      setWhUrl('');
      setWhSecret('');
      setWhMaxRetries(3);
    }
  };

  const handleSaveBoardConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    await updateBoardConfig({
      defaultEndpointUrl: boardEndpoint.trim() || null,
      ...(boardToken.trim() ? { token: boardToken.trim() } : {}),
    });
    setBoardToken('');
  };

  return (
    <div
      data-testid="automation-notifications-view"
      className="flex-1 overflow-y-auto p-4 pr-7 sm:p-5 sm:pr-9 space-y-5"
    >
      {/* Privacy Notice */}
      <div className="flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-800 dark:text-emerald-300">
        <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5" />
        <span>{t('automations.notifications.privacyNotice')}</span>
      </div>

      {/* Desktop Notification Settings */}
      <div className="rounded-xl border border-ag-border bg-ag-panel p-4 space-y-3 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-bold text-ag-textPrimary">
            <Bell className="h-4 w-4 text-ag-primary shrink-0" />
            <span>{t('automations.notifications.desktopHeading')}</span>
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-ag-border bg-ag-sidebar px-2.5 py-0.5 text-[10px] font-mono text-ag-textSecondary">
              {t('automations.notifications.permissionLabel', { status: browserPermission })}
            </span>
            {browserPermission === 'default' && (
              <button
                type="button"
                onClick={() => void handleRequestPermission()}
                className="rounded-lg border border-ag-primary/40 bg-ag-primaryLight px-2.5 py-1 text-[11px] font-medium text-ag-primary cursor-pointer"
              >
                {t('automations.actions.requestPermission')}
              </button>
            )}
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs text-ag-textPrimary cursor-pointer">
          <input
            type="checkbox"
            data-testid="desktop-notifications-toggle"
            checked={settings?.desktopEnabled ?? true}
            onChange={(e) => void updateSettings({ desktopEnabled: e.target.checked })}
            className="rounded border-ag-border"
          />
          <span>{t('automations.notifications.desktopEnabledLabel')}</span>
        </label>

        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-ag-textSecondary">
            {t('automations.notifications.eventsLabel')}
          </div>
          <div className="flex flex-wrap gap-2">
            {AUTOMATION_NOTIFICATION_EVENTS.map((ev) => (
              <label
                key={ev}
                className="inline-flex items-center gap-1.5 rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1 text-[11px] text-ag-textPrimary cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={settings?.desktopEvents.includes(ev) ?? true}
                  onChange={() => toggleDesktopEvent(ev)}
                  className="rounded border-ag-border"
                />
                <span>{t(`automations.notifications.events.${ev}` as 'automations.notifications.events.needs_human')}</span>
              </label>
            ))}
          </div>
        </div>
      </div>

      {/* Webhook Targets */}
      <div className="rounded-xl border border-ag-border bg-ag-panel p-4 space-y-4 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-ag-textPrimary">
              {t('automations.notifications.webhookHeading')}
            </h2>
            <p className="text-[11px] text-ag-textMuted">
              {t('automations.notifications.webhookRetryHint')}
            </p>
          </div>
          <label className="flex items-center gap-2 text-xs text-ag-textPrimary cursor-pointer">
            <input
              type="checkbox"
              checked={settings?.webhookEnabled ?? true}
              onChange={(e) => void updateSettings({ webhookEnabled: e.target.checked })}
              className="rounded border-ag-border"
            />
            <span>{t('automations.notifications.webhookEnabledLabel')}</span>
          </label>
        </div>

        {/* Add Webhook Form */}
        <form
          onSubmit={handleAddWebhook}
          className="rounded-xl border border-ag-border bg-ag-sidebar/60 p-3 space-y-3"
        >
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.notifications.webhookNameLabel')}
              </label>
              <input
                data-testid="webhook-name-input"
                type="text"
                value={whName}
                onChange={(e) => setWhName(e.target.value)}
                placeholder="Ops Alert Webhook"
                className="w-full rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5 text-xs text-ag-textPrimary"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.notifications.webhookUrlLabel')}
              </label>
              <input
                data-testid="webhook-url-input"
                type="url"
                value={whUrl}
                onChange={(e) => setWhUrl(e.target.value)}
                placeholder="https://example.com/hooks/harni"
                className="w-full rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.notifications.webhookSecretLabel')}
              </label>
              <input
                type="password"
                value={whSecret}
                onChange={(e) => setWhSecret(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.notifications.webhookMaxRetriesLabel')}
              </label>
              <input
                type="number"
                min={0}
                max={5}
                value={whMaxRetries}
                onChange={(e) => setWhMaxRetries(Number(e.target.value))}
                className="w-full rounded-lg border border-ag-border bg-ag-panel px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {AUTOMATION_NOTIFICATION_EVENTS.map((ev) => (
              <label
                key={ev}
                className="inline-flex items-center gap-1 rounded border border-ag-border bg-ag-panel px-2 py-0.5 text-[10px] text-ag-textSecondary cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={whEvents.includes(ev)}
                  onChange={() => toggleWhEvent(ev)}
                  className="rounded border-ag-border"
                />
                <span>{ev}</span>
              </label>
            ))}
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              data-testid="webhook-add-btn"
              className="inline-flex items-center gap-1 rounded-lg bg-ag-primary px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t('automations.actions.addWebhook')}</span>
            </button>
          </div>
        </form>

        {/* Webhook List */}
        {!settings || settings.webhooks.length === 0 ? (
          <p className="text-xs text-ag-textMuted">{t('automations.empty.noWebhooks')}</p>
        ) : (
          <div className="space-y-2">
            {settings.webhooks.map((wh) => (
              <div
                key={wh.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ag-border bg-ag-bg p-3 min-w-0"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-ag-textPrimary">{wh.name}</span>
                    {wh.hasSecret && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                        <Lock className="h-2.5 w-2.5" />
                        <span>{t('automations.notifications.secretConfigured')}</span>
                      </span>
                    )}
                    <span className="rounded bg-ag-sidebar px-1.5 py-0.5 font-mono text-[10px] text-ag-textMuted">
                      retries: {wh.maxRetries}
                    </span>
                  </div>
                  <div className="truncate font-mono text-[11px] text-ag-textMuted">{wh.url}</div>
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {wh.events.map((ev) => (
                      <span
                        key={ev}
                        className="rounded border border-ag-border bg-ag-sidebar px-1.5 py-0.5 font-mono text-[9px] text-ag-textSecondary"
                      >
                        {ev}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <input
                    type="checkbox"
                    checked={wh.enabled}
                    onChange={(e) => void updateWebhook(wh.id, { enabled: e.target.checked })}
                    className="rounded border-ag-border cursor-pointer"
                  />
                  <button
                    type="button"
                    onClick={() => void testWebhook(wh.id)}
                    className="inline-flex items-center gap-1 rounded-md border border-ag-border bg-ag-panel px-2 py-1 text-[10px] font-medium text-ag-textSecondary hover:text-ag-primary cursor-pointer"
                  >
                    <Send className="h-3 w-3" />
                    <span>{t('automations.actions.testWebhook')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteWebhook(wh.id)}
                    aria-label={t('automations.actions.delete')}
                    className="rounded-md border border-rose-500/30 bg-rose-500/10 p-1 text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Agent Board Integration Config */}
      <div className="rounded-xl border border-ag-border bg-ag-panel p-4 space-y-3 min-w-0">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-bold text-ag-textPrimary">
              <Kanban className="h-4 w-4 text-ag-primary shrink-0" />
              <span>{t('automations.agentBoard.heading')}</span>
            </h2>
            <p className="mt-0.5 text-[11px] text-ag-textMuted">
              {t('automations.agentBoard.subtitle')}
            </p>
          </div>
          <span
            className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
              boardStatus?.mcpConnected
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-ag-border bg-ag-sidebar text-ag-textMuted'
            }`}
          >
            {t('automations.agentBoard.mcpStatus')}:{' '}
            {boardStatus?.mcpConnected
              ? `${t('automations.agentBoard.connected')} (${boardStatus.mcpServerName})`
              : t('automations.agentBoard.disconnected')}
          </span>
        </div>

        <form onSubmit={handleSaveBoardConfig} className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
              {t('automations.agentBoard.endpointLabel')}
            </label>
            <input
              type="url"
              value={boardEndpoint}
              onChange={(e) => setBoardEndpoint(e.target.value)}
              placeholder="http://127.0.0.1:4100/mcp"
              className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
              {t('automations.agentBoard.tokenLabel')}
            </label>
            <input
              type="password"
              value={boardToken}
              onChange={(e) => setBoardToken(e.target.value)}
              placeholder={
                boardStatus?.tokenConfigured
                  ? t('automations.agentBoard.tokenConfigured', {
                      masked: boardStatus.maskedToken ?? '••••',
                    })
                  : t('automations.agentBoard.tokenNotConfigured')
              }
              className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
            />
          </div>
          <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10px] text-amber-700 dark:text-amber-300">
              {t('automations.agentBoard.tokenWarning')}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {boardStatus?.tokenConfigured && (
                <button
                  type="button"
                  onClick={() => void updateBoardConfig({ clearToken: true })}
                  className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-700 dark:text-rose-300 cursor-pointer"
                >
                  {t('automations.actions.clearToken')}
                </button>
              )}
              <button
                type="button"
                onClick={() => void discoverBoard({ endpointUrl: boardEndpoint.trim() || undefined })}
                className="rounded-lg border border-ag-border bg-ag-sidebar px-2.5 py-1 text-[11px] text-ag-textSecondary hover:text-ag-primary cursor-pointer"
              >
                {t('automations.actions.discoverBoard')}
              </button>
              <button
                type="submit"
                className="rounded-lg bg-ag-primary px-3 py-1 text-[11px] font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                {t('automations.actions.saveConfig')}
              </button>
            </div>
          </div>
        </form>

        {boardCatalog && (
          <div className="rounded-lg border border-ag-border bg-ag-bg p-2.5 text-[11px] space-y-1">
            {boardCatalog.error ? (
              <div className="text-rose-700 dark:text-rose-300">{boardCatalog.error}</div>
            ) : (
              <div className="flex flex-wrap gap-3 text-ag-textSecondary">
                <span>
                  {t('automations.agentBoard.boardsFound', { count: boardCatalog.boards.length })}
                </span>
                <span>
                  {t('automations.agentBoard.templatesFound', {
                    count: boardCatalog.templates.length,
                  })}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Delivery & Failure Log */}
      <div className="rounded-xl border border-ag-border bg-ag-panel p-4 space-y-3 min-w-0">
        <h3 className="text-xs font-semibold text-ag-textPrimary">
          {t('automations.notifications.deliveriesHeading')} ({deliveries.length})
        </h3>
        {deliveries.length === 0 ? (
          <p className="text-xs text-ag-textMuted">{t('automations.empty.noDeliveries')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[540px] text-left text-[11px]">
              <thead className="border-b border-ag-border text-ag-textMuted">
                <tr>
                  <th className="py-2 pr-3 font-medium">{t('automations.notifications.colChannel')}</th>
                  <th className="py-2 pr-3 font-medium">{t('automations.notifications.colEvent')}</th>
                  <th className="py-2 pr-3 font-medium">{t('automations.notifications.colTarget')}</th>
                  <th className="py-2 pr-3 font-medium">{t('automations.notifications.colStatus')}</th>
                  <th className="py-2 pr-3 font-medium">{t('automations.notifications.colAttempts')}</th>
                  <th className="py-2 font-medium">{t('automations.notifications.colDetail')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ag-border/60 font-mono">
                {deliveries.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2 pr-3">{d.channel}</td>
                    <td className="py-2 pr-3">{d.event}</td>
                    <td className="py-2 pr-3 max-w-[180px] truncate">
                      {d.webhookName || d.automationName}
                    </td>
                    <td className="py-2 pr-3">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-sans font-semibold ${
                          d.status === 'sent'
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : d.status === 'failed'
                              ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                              : 'border-ag-border bg-ag-sidebar text-ag-textMuted'
                        }`}
                      >
                        {t(`automations.status.${d.status}` as 'automations.status.sent')}
                      </span>
                    </td>
                    <td className="py-2 pr-3">
                      {d.attempts}/{d.maxAttempts}
                    </td>
                    <td className="py-2 max-w-[200px] truncate text-ag-textMuted">
                      {d.errorMessage || (d.httpStatus ? `HTTP ${d.httpStatus}` : 'ok')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
