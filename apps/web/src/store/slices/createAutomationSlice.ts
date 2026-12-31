import type { StateCreator } from 'zustand';
import type {
  ApplyAutomationTemplateInput,
  ApproveAutomationGrantInput,
  AutomationAgentBoardCatalog,
  AutomationAgentBoardGlobalStatus,
  AutomationConditionOverview,
  AutomationCostOverview,
  AutomationDaemonStatus,
  AutomationDraft,
  AutomationExportPayload,
  AutomationInboundEvent,
  AutomationNotificationDeliveryRecord,
  AutomationNotificationSettings,
  AutomationRunRecord,
  AutomationRunWithMeta,
  AutomationScope,
  AutomationTemplate,
  AutomationTriggerAuditRecord,
  AutomationWebhookTarget,
  AutomationWithHistory,
  CreateAutomationInput,
  CreateAutomationWebhookInput,
  UpdateAutomationInput,
  UpdateAutomationWebhookInput,
} from '@harni/types';
import type { AgentStoreState, AutomationSlice } from '../types.js';
import { apiFetch } from '../utils.js';

function resolveActiveWorkspaceRoot(state: AgentStoreState): string | undefined {
  const currentSession = state.sessions.find((s) => s.id === state.currentSessionId);
  const activeFolder =
    state.folders.find((f) => f.id === currentSession?.folderId) ||
    state.folders.find((f) => f.id === state.activeFolderId);
  const candidate = activeFolder?.path || state.workspaceInfo?.rootPath;
  return candidate && candidate.trim() ? candidate.trim() : undefined;
}

async function readErrorText(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data?.error === 'string' && data.error.trim()) {
      return data.error;
    }
  } catch {
    // ignore non-JSON body
  }
  return fallback;
}

function upsertAutomationInList(
  list: AutomationWithHistory[],
  nextItem: AutomationWithHistory,
): AutomationWithHistory[] {
  const idx = list.findIndex((item) => item.id === nextItem.id);
  if (idx === -1) {
    return [nextItem, ...list];
  }
  const updated = [...list];
  updated[idx] = nextItem;
  return updated;
}

export const createAutomationSlice: StateCreator<AgentStoreState, [], [], AutomationSlice> = (
  set,
  get,
) => ({
  automations: [],
  selectedAutomationId: null,
  automationActiveSubTab: 'overview',
  isLoadingAutomations: false,
  isRunningAutomationId: null,
  isDraftingAutomation: false,
  automationError: null,
  automationModalOpen: false,
  automationEditingId: null,
  automationDraft: null,
  automationTemplateForModal: null,
  automationTemplates: [],
  automationRunsFiltered: [],
  automationCostOverview: null,
  automationNotificationSettings: null,
  automationNotificationDeliveries: [],
  automationLiveNotifications: [],
  automationAgentBoardStatus: null,
  automationAgentBoardCatalog: null,
  automationTriggerEvents: [],
  automationConditionOverview: null,
  automationDaemonStatus: null,

  fetchAutomations: async (options) => {
    set({ isLoadingAutomations: true, automationError: null });
    try {
      const params = new URLSearchParams();
      if (options?.scope) params.set('scope', options.scope);
      const workspaceRoot = options?.workspaceRoot ?? resolveActiveWorkspaceRoot(get());
      if (workspaceRoot) params.set('workspaceRoot', workspaceRoot);
      const qs = params.toString();
      const res = await apiFetch(`/api/automations${qs ? `?${qs}` : ''}`);
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to load automations (${res.status})`);
        set({ automationError: msg, isLoadingAutomations: false });
        return;
      }
      const data = (await res.json()) as { automations?: AutomationWithHistory[] };
      const list = Array.isArray(data.automations) ? data.automations : [];
      const currentSelected = get().selectedAutomationId;
      const nextSelected =
        currentSelected && list.some((a) => a.id === currentSelected)
          ? currentSelected
          : list[0]?.id ?? null;
      set({
        automations: list,
        selectedAutomationId: nextSelected,
        isLoadingAutomations: false,
      });
    } catch (err) {
      set({
        automationError: err instanceof Error ? err.message : String(err),
        isLoadingAutomations: false,
      });
    }
  },

  setSelectedAutomationId: (id) => set({ selectedAutomationId: id }),

  setAutomationActiveSubTab: (tab) => set({ automationActiveSubTab: tab }),

  openAutomationCreateModal: (draft) =>
    set({
      automationModalOpen: true,
      automationEditingId: null,
      automationDraft: draft ?? null,
      automationTemplateForModal: null,
      automationError: null,
    }),

  openAutomationTemplateModal: (template) =>
    set({
      automationModalOpen: true,
      automationEditingId: null,
      automationDraft: null,
      automationTemplateForModal: template,
      automationError: null,
    }),

  openAutomationEditModal: (id) =>
    set({
      automationModalOpen: true,
      automationEditingId: id,
      automationDraft: null,
      automationTemplateForModal: null,
      automationError: null,
    }),

  closeAutomationModal: () =>
    set({
      automationModalOpen: false,
      automationEditingId: null,
      automationDraft: null,
      automationTemplateForModal: null,
    }),

  draftAutomationFromNL: async (input, timezone) => {
    set({ isDraftingAutomation: true, automationError: null });
    try {
      const state = get();
      const workspaceRoot = resolveActiveWorkspaceRoot(state);
      const res = await apiFetch('/api/automations/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          input,
          ...(workspaceRoot ? { workspaceRoot } : {}),
          ...(timezone ? { timezone } : {}),
          scope: 'workspace',
        }),
      });
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to parse automation draft (${res.status})`);
        set({ automationError: msg, isDraftingAutomation: false });
        return null;
      }
      const data = (await res.json()) as { draft?: AutomationDraft };
      const draft = data.draft ?? null;
      set({
        automationDraft: draft,
        isDraftingAutomation: false,
      });
      return draft;
    } catch (err) {
      set({
        automationError: err instanceof Error ? err.message : String(err),
        isDraftingAutomation: false,
      });
      return null;
    }
  },

  createAutomation: async (input: CreateAutomationInput) => {
    set({ automationError: null });
    try {
      const res = await apiFetch('/api/automations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to create automation (${res.status})`);
        set({ automationError: msg });
        return null;
      }
      const data = (await res.json()) as { automation: AutomationWithHistory };
      set((state) => ({
        automations: upsertAutomationInList(state.automations, data.automation),
        selectedAutomationId: data.automation.id,
        automationActiveSubTab: 'overview',
        automationModalOpen: false,
        automationEditingId: null,
        automationDraft: null,
        automationTemplateForModal: null,
      }));
      return data.automation;
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  createAutomationFromTemplate: async (input: ApplyAutomationTemplateInput) => {
    set({ automationError: null });
    try {
      const res = await apiFetch('/api/automations/from-template', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to create from template (${res.status})`);
        set({ automationError: msg });
        return null;
      }
      const data = (await res.json()) as { automation: AutomationWithHistory };
      set((state) => ({
        automations: upsertAutomationInList(state.automations, data.automation),
        selectedAutomationId: data.automation.id,
        automationActiveSubTab: 'overview',
        automationModalOpen: false,
        automationEditingId: null,
        automationDraft: null,
        automationTemplateForModal: null,
      }));
      return data.automation;
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  updateAutomation: async (id: string, patch: UpdateAutomationInput) => {
    set({ automationError: null });
    try {
      const res = await apiFetch(`/api/automations/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to update automation (${res.status})`);
        set({ automationError: msg });
        return null;
      }
      const data = (await res.json()) as { automation: AutomationWithHistory };
      set((state) => ({
        automations: upsertAutomationInList(state.automations, data.automation),
        selectedAutomationId: data.automation.id,
        automationModalOpen: false,
        automationEditingId: null,
        automationDraft: null,
        automationTemplateForModal: null,
      }));
      return data.automation;
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  deleteAutomation: async (id: string) => {
    set({ automationError: null });
    try {
      const res = await apiFetch(`/api/automations/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to delete automation (${res.status})`);
        set({ automationError: msg });
        return false;
      }
      get().handleAutomationDeleted(id);
      return true;
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return false;
    }
  },

  toggleAutomationEnabled: async (id: string, enabled: boolean) => {
    set({ automationError: null });
    try {
      const res = await apiFetch(`/api/automations/${encodeURIComponent(id)}/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to toggle automation (${res.status})`);
        set({ automationError: msg });
        return null;
      }
      const data = (await res.json()) as { automation: AutomationWithHistory };
      get().handleAutomationUpdated(data.automation);
      return data.automation;
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  runAutomationNow: async (id: string, mode?: 'trial' | 'strict') => {
    set({ isRunningAutomationId: id, automationError: null });
    try {
      const res = await apiFetch(`/api/automations/${encodeURIComponent(id)}/run-now`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mode ? { mode } : {}),
      });
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to run automation (${res.status})`);
        set({ automationError: msg, isRunningAutomationId: null });
        return null;
      }
      const data = (await res.json()) as {
        run: AutomationRunRecord;
        automation: AutomationWithHistory;
      };
      get().handleAutomationUpdated(data.automation);
      set({ isRunningAutomationId: null });
      return data;
    } catch (err) {
      set({
        automationError: err instanceof Error ? err.message : String(err),
        isRunningAutomationId: null,
      });
      return null;
    }
  },

  approveAutomationGrants: async (id: string, grants: ApproveAutomationGrantInput[]) => {
    set({ automationError: null });
    try {
      const res = await apiFetch(`/api/automations/${encodeURIComponent(id)}/grants/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grants }),
      });
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to approve grants (${res.status})`);
        set({ automationError: msg });
        return null;
      }
      const data = (await res.json()) as { automation: AutomationWithHistory };
      get().handleAutomationUpdated(data.automation);
      return data.automation;
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  revokeAutomationGrant: async (id: string, grantId: string) => {
    set({ automationError: null });
    try {
      const res = await apiFetch(
        `/api/automations/${encodeURIComponent(id)}/grants/${encodeURIComponent(grantId)}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to revoke grant (${res.status})`);
        set({ automationError: msg });
        return null;
      }
      const data = (await res.json()) as { automation: AutomationWithHistory };
      get().handleAutomationUpdated(data.automation);
      return data.automation;
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  acceptAutomationRunDiff: async (automationId, runId, options) => {
    set({ automationError: null });
    try {
      const res = await apiFetch(
        `/api/automations/${encodeURIComponent(automationId)}/runs/${encodeURIComponent(runId)}/accept`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(options ?? {}),
        },
      );
      const data = (await res.json()) as {
        success?: boolean;
        message?: string;
        automation?: AutomationWithHistory;
        error?: string;
      };
      if (data.automation) {
        get().handleAutomationUpdated(data.automation);
      }
      if (!res.ok || !data.success) {
        set({ automationError: data.message || data.error || 'Failed to accept run diff' });
        return false;
      }
      return true;
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return false;
    }
  },

  discardAutomationRunDiff: async (automationId, runId) => {
    set({ automationError: null });
    try {
      const res = await apiFetch(
        `/api/automations/${encodeURIComponent(automationId)}/runs/${encodeURIComponent(runId)}/discard`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      );
      const data = (await res.json()) as {
        success?: boolean;
        message?: string;
        automation?: AutomationWithHistory;
        error?: string;
      };
      if (data.automation) {
        get().handleAutomationUpdated(data.automation);
      }
      if (!res.ok || !data.success) {
        set({ automationError: data.message || data.error || 'Failed to discard run diff' });
        return false;
      }
      return true;
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return false;
    }
  },

  exportAutomationsJson: async (scope: AutomationScope, workspaceRoot?: string) => {
    set({ automationError: null });
    try {
      const params = new URLSearchParams({ scope });
      const resolvedRoot = workspaceRoot ?? resolveActiveWorkspaceRoot(get());
      if (scope === 'workspace' && resolvedRoot) {
        params.set('workspaceRoot', resolvedRoot);
      }
      const res = await apiFetch(`/api/automations/export?${params.toString()}`);
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to export automations (${res.status})`);
        set({ automationError: msg });
        return null;
      }
      return (await res.json()) as AutomationExportPayload;
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  // --- Phase 2 Actions ---

  fetchAutomationTemplates: async () => {
    try {
      const res = await apiFetch('/api/automations/templates');
      if (!res.ok) return;
      const data = (await res.json()) as { templates?: AutomationTemplate[] };
      if (Array.isArray(data.templates)) {
        set({ automationTemplates: data.templates });
      }
    } catch {
      // Non-fatal
    }
  },

  fetchFilteredAutomationRuns: async (filter) => {
    try {
      const params = new URLSearchParams();
      if (filter?.automationId) params.set('automationId', filter.automationId);
      if (filter?.status) params.set('status', filter.status);
      if (filter?.from !== undefined) params.set('from', String(filter.from));
      if (filter?.to !== undefined) params.set('to', String(filter.to));
      if (filter?.search) params.set('search', filter.search);
      if (filter?.limit !== undefined) params.set('limit', String(filter.limit));
      const qs = params.toString();
      const res = await apiFetch(`/api/automations/runs${qs ? `?${qs}` : ''}`);
      if (!res.ok) return;
      const data = (await res.json()) as { runs?: AutomationRunWithMeta[] };
      if (Array.isArray(data.runs)) {
        set({ automationRunsFiltered: data.runs });
      }
    } catch {
      // Non-fatal
    }
  },

  fetchAutomationCostOverview: async (options) => {
    try {
      const params = new URLSearchParams();
      if (options?.scope) params.set('scope', options.scope);
      const workspaceRoot = options?.workspaceRoot ?? resolveActiveWorkspaceRoot(get());
      if (workspaceRoot) params.set('workspaceRoot', workspaceRoot);
      const qs = params.toString();
      const res = await apiFetch(`/api/automations/cost-summary${qs ? `?${qs}` : ''}`);
      if (!res.ok) return;
      const data = (await res.json()) as AutomationCostOverview;
      if (data && Array.isArray(data.automations)) {
        set({ automationCostOverview: data });
      }
    } catch {
      // Non-fatal
    }
  },

  fetchAutomationNotificationSettings: async () => {
    try {
      const res = await apiFetch('/api/automations/notifications/settings');
      if (!res.ok) return;
      const data = (await res.json()) as { settings?: AutomationNotificationSettings };
      if (data.settings) {
        set({ automationNotificationSettings: data.settings });
      }
    } catch {
      // Non-fatal
    }
  },

  updateAutomationNotificationSettings: async (patch) => {
    set({ automationError: null });
    try {
      const res = await apiFetch('/api/automations/notifications/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to update notification settings (${res.status})`);
        set({ automationError: msg });
        return;
      }
      const data = (await res.json()) as { settings?: AutomationNotificationSettings };
      if (data.settings) {
        set({ automationNotificationSettings: data.settings });
      }
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
    }
  },

  createAutomationWebhook: async (input: CreateAutomationWebhookInput) => {
    set({ automationError: null });
    try {
      const res = await apiFetch('/api/automations/notifications/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to create webhook (${res.status})`);
        set({ automationError: msg });
        return null;
      }
      const data = (await res.json()) as { webhook: AutomationWebhookTarget };
      await get().fetchAutomationNotificationSettings();
      return data.webhook;
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  updateAutomationWebhook: async (webhookId: string, patch: UpdateAutomationWebhookInput) => {
    set({ automationError: null });
    try {
      const res = await apiFetch(
        `/api/automations/notifications/webhooks/${encodeURIComponent(webhookId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        },
      );
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to update webhook (${res.status})`);
        set({ automationError: msg });
        return null;
      }
      const data = (await res.json()) as { webhook: AutomationWebhookTarget };
      await get().fetchAutomationNotificationSettings();
      return data.webhook;
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  deleteAutomationWebhook: async (webhookId: string) => {
    set({ automationError: null });
    try {
      const res = await apiFetch(
        `/api/automations/notifications/webhooks/${encodeURIComponent(webhookId)}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to delete webhook (${res.status})`);
        set({ automationError: msg });
        return false;
      }
      await get().fetchAutomationNotificationSettings();
      return true;
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return false;
    }
  },

  testAutomationWebhook: async (webhookId: string) => {
    set({ automationError: null });
    try {
      const res = await apiFetch(
        `/api/automations/notifications/webhooks/${encodeURIComponent(webhookId)}/test`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      );
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to test webhook (${res.status})`);
        set({ automationError: msg });
        return null;
      }
      const data = (await res.json()) as { delivery: AutomationNotificationDeliveryRecord };
      await get().fetchAutomationNotificationDeliveries();
      return data.delivery;
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  fetchAutomationNotificationDeliveries: async (options) => {
    try {
      const params = new URLSearchParams();
      if (options?.automationId) params.set('automationId', options.automationId);
      if (options?.channel) params.set('channel', options.channel);
      if (options?.status) params.set('status', options.status);
      if (options?.limit !== undefined) params.set('limit', String(options.limit));
      const qs = params.toString();
      const res = await apiFetch(`/api/automations/notifications/deliveries${qs ? `?${qs}` : ''}`);
      if (!res.ok) return;
      const data = (await res.json()) as { deliveries?: AutomationNotificationDeliveryRecord[] };
      if (Array.isArray(data.deliveries)) {
        set({ automationNotificationDeliveries: data.deliveries });
      }
    } catch {
      // Non-fatal
    }
  },

  fetchAutomationAgentBoardStatus: async () => {
    try {
      const res = await apiFetch('/api/automations/agent-board/config');
      if (!res.ok) return;
      const data = (await res.json()) as { status?: AutomationAgentBoardGlobalStatus };
      if (data.status) {
        set({ automationAgentBoardStatus: data.status });
      }
    } catch {
      // Non-fatal
    }
  },

  updateAutomationAgentBoardConfig: async (input) => {
    set({ automationError: null });
    try {
      const res = await apiFetch('/api/automations/agent-board/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to update Agent Board config (${res.status})`);
        set({ automationError: msg });
        return;
      }
      const data = (await res.json()) as { status?: AutomationAgentBoardGlobalStatus };
      if (data.status) {
        set({ automationAgentBoardStatus: data.status });
      }
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
    }
  },

  discoverAutomationAgentBoard: async (options) => {
    try {
      const params = new URLSearchParams();
      if (options?.transport) params.set('transport', options.transport);
      if (options?.mcpServerName) params.set('mcpServerName', options.mcpServerName);
      if (options?.endpointUrl) params.set('endpointUrl', options.endpointUrl);
      const qs = params.toString();
      const res = await apiFetch(`/api/automations/agent-board/discover${qs ? `?${qs}` : ''}`);
      if (!res.ok) return;
      const data = (await res.json()) as AutomationAgentBoardCatalog;
      set({ automationAgentBoardCatalog: data });
    } catch {
      // Non-fatal
    }
  },

  dismissAutomationLiveNotification: (notificationId) =>
    set((state) => ({
      automationLiveNotifications: state.automationLiveNotifications.filter(
        (n) => n.id !== notificationId,
      ),
    })),

  // --- Phase 3 Actions ---

  fetchAutomationTriggerEvents: async (filter) => {
    try {
      const params = new URLSearchParams();
      if (filter?.automationId) params.set('automationId', filter.automationId);
      if (filter?.kind) params.set('kind', filter.kind);
      if (filter?.outcome) params.set('outcome', filter.outcome);
      if (filter?.limit !== undefined) params.set('limit', String(filter.limit));
      const qs = params.toString();
      const res = await apiFetch(`/api/automations/events${qs ? `?${qs}` : ''}`);
      if (!res.ok) return;
      const data = (await res.json()) as { events?: AutomationTriggerAuditRecord[] };
      if (Array.isArray(data.events)) {
        set({ automationTriggerEvents: data.events });
      }
    } catch {
      // Non-fatal
    }
  },

  fetchAutomationConditionOverview: async (options) => {
    try {
      const params = new URLSearchParams();
      if (options?.scope) params.set('scope', options.scope);
      const workspaceRoot = options?.workspaceRoot ?? resolveActiveWorkspaceRoot(get());
      if (workspaceRoot) params.set('workspaceRoot', workspaceRoot);
      const qs = params.toString();
      const res = await apiFetch(`/api/automations/condition-summary${qs ? `?${qs}` : ''}`);
      if (!res.ok) return;
      const data = (await res.json()) as AutomationConditionOverview;
      if (data && Array.isArray(data.automations)) {
        set({ automationConditionOverview: data });
      }
    } catch {
      // Non-fatal
    }
  },

  fetchAutomationDaemonStatus: async () => {
    try {
      const res = await apiFetch('/api/automations/daemon-status');
      if (!res.ok) return;
      const data = (await res.json()) as { status?: AutomationDaemonStatus };
      if (data.status) {
        set({ automationDaemonStatus: data.status });
      }
    } catch {
      // Non-fatal
    }
  },

  dispatchAutomationEvent: async (
    payload: AutomationInboundEvent & { automationId?: string; workspaceRoot?: string },
  ) => {
    set({ automationError: null });
    try {
      const workspaceRoot = payload.workspaceRoot ?? resolveActiveWorkspaceRoot(get());
      const res = await apiFetch('/api/automations/events/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          ...(workspaceRoot ? { workspaceRoot } : {}),
        }),
      });
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to dispatch event (${res.status})`);
        set({ automationError: msg });
        return null;
      }
      const data = (await res.json()) as {
        results?: Array<{
          automationId?: string;
          auditRecord: AutomationTriggerAuditRecord;
          run?: AutomationRunRecord;
        }>;
      };
      void get().fetchAutomationTriggerEvents({ limit: 50 });
      void get().fetchAutomationConditionOverview();
      void get().fetchAutomations();
      return data.results ?? [];
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  setAutomationInboundSecret: async (id: string, secret: string) => {
    set({ automationError: null });
    try {
      const res = await apiFetch(`/api/automations/${encodeURIComponent(id)}/webhook-secret`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret }),
      });
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to set inbound webhook secret (${res.status})`);
        set({ automationError: msg });
        return null;
      }
      const data = (await res.json()) as { automation: AutomationWithHistory };
      get().handleAutomationUpdated(data.automation);
      return data.automation;
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  clearAutomationInboundSecret: async (id: string) => {
    set({ automationError: null });
    try {
      const res = await apiFetch(`/api/automations/${encodeURIComponent(id)}/webhook-secret`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const msg = await readErrorText(res, `Failed to clear inbound webhook secret (${res.status})`);
        set({ automationError: msg });
        return null;
      }
      const data = (await res.json()) as { automation: AutomationWithHistory };
      get().handleAutomationUpdated(data.automation);
      return data.automation;
    } catch (err) {
      set({ automationError: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  handleAutomationTriggerEvent: (record) => {
    set((state) => ({
      automationTriggerEvents: [
        record,
        ...state.automationTriggerEvents.filter((e) => e.id !== record.id),
      ].slice(0, 100),
    }));
  },

  handleAutomationUpdated: (automation) => {
    set((state) => ({
      automations: upsertAutomationInList(state.automations, automation),
      selectedAutomationId: state.selectedAutomationId ?? automation.id,
    }));
  },

  handleAutomationDeleted: (automationId) => {
    set((state) => {
      const remaining = state.automations.filter((a) => a.id !== automationId);
      const nextSelected =
        state.selectedAutomationId === automationId
          ? remaining[0]?.id ?? null
          : state.selectedAutomationId;
      return {
        automations: remaining,
        selectedAutomationId: nextSelected,
      };
    });
  },

  handleAutomationRunStarted: (automationId, run) => {
    set((state) => ({
      isRunningAutomationId: automationId,
      automations: state.automations.map((auto) => {
        if (auto.id !== automationId) return auto;
        const withoutDup = auto.runHistory.filter((r) => r.id !== run.id);
        return {
          ...auto,
          runHistory: [run, ...withoutDup],
        };
      }),
    }));
  },

  handleAutomationRunCompleted: (automationId, _run, automation) => {
    set((state) => ({
      isRunningAutomationId:
        state.isRunningAutomationId === automationId ? null : state.isRunningAutomationId,
      automations: upsertAutomationInList(state.automations, automation),
    }));
  },

  handleAutomationDraft: (draft) => {
    set({
      activeWorkspaceView: 'automations',
      automationActiveSubTab: 'overview',
      automationModalOpen: true,
      automationEditingId: null,
      automationDraft: draft,
      automationTemplateForModal: null,
    });
  },

  handleAutomationNotification: (payload) => {
    const notif = payload.notification;
    set((state) => ({
      automationLiveNotifications: [
        notif,
        ...state.automationLiveNotifications.filter((n) => n.id !== notif.id),
      ].slice(0, 6),
    }));

    if (
      payload.desktopEnabled &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted'
    ) {
      try {
        new Notification(notif.title, {
          body: notif.body,
          tag: `harni-auto-${notif.automationId}-${notif.event}`,
        });
      } catch {
        // Non-fatal browser notification error
      }
    }

    if (get().automationActiveSubTab === 'notifications') {
      void get().fetchAutomationNotificationDeliveries();
    }
  },
});
