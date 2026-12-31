import React from 'react';
import { AlertTriangle, Bell, CheckCircle2, X } from 'lucide-react';
import { useI18n } from '../../i18n/useI18n.js';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';

export const AutomationNotificationBanner: React.FC = () => {
  const { t } = useI18n();
  const {
    notifications,
    dismiss,
    setActiveWorkspaceView,
    setSelectedAutomationId,
    setAutomationActiveSubTab,
  } = useAgentStore(
    useShallow((s) => ({
      notifications: s.automationLiveNotifications,
      dismiss: s.dismissAutomationLiveNotification,
      setActiveWorkspaceView: s.setActiveWorkspaceView,
      setSelectedAutomationId: s.setSelectedAutomationId,
      setAutomationActiveSubTab: s.setAutomationActiveSubTab,
    })),
  );

  if (notifications.length === 0) return null;

  return (
    <div
      data-testid="automation-notification-banner"
      className="fixed bottom-4 right-4 z-50 flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2 pointer-events-none"
    >
      {notifications.slice(0, 3).map((notif) => {
        const isCritical = notif.severity === 'critical';
        const isWarning = notif.severity === 'warning';
        const tone = isCritical
          ? 'border-rose-500/50 bg-rose-950/95 text-rose-50 shadow-rose-950/40'
          : isWarning
            ? 'border-amber-500/50 bg-amber-950/95 text-amber-50 shadow-amber-950/40'
            : 'border-emerald-500/40 bg-ag-panel text-ag-textPrimary';

        return (
          <div
            key={notif.id}
            data-testid={`automation-toast-${notif.event}`}
            className={`pointer-events-auto rounded-xl border p-3 shadow-xl backdrop-blur-md space-y-2 ${tone}`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2 min-w-0">
                {isCritical ? (
                  <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
                ) : isWarning ? (
                  <Bell className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500 mt-0.5" />
                )}
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold">{notif.title}</div>
                  <p className="mt-0.5 text-[11px] opacity-90 break-words">{notif.body}</p>
                </div>
              </div>
              <button
                type="button"
                aria-label={t('automations.actions.dismiss')}
                onClick={() => dismiss(notif.id)}
                className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setActiveWorkspaceView('automations');
                  setAutomationActiveSubTab('overview');
                  setSelectedAutomationId(notif.automationId);
                  dismiss(notif.id);
                }}
                className="rounded-md bg-ag-primary px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 cursor-pointer"
              >
                {t('automations.actions.viewAndHandle')}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
};
