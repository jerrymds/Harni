import React, { useEffect, useState } from 'react';
import { AlertTriangle, Kanban, ShieldAlert, Sparkles, X, Zap } from 'lucide-react';
import {
  AUTOMATION_EVENT_TRIGGER_KINDS,
  DEFAULT_AUTOMATION_BUDGET,
  DEFAULT_AUTOMATION_JITTER_MS,
  DEFAULT_AUTOMATION_MAX_ITERATIONS,
  DEFAULT_AUTOMATION_MAX_PARALLEL_RUNS,
  DEFAULT_AUTOMATION_MAX_RUNTIME_MS,
  DEFAULT_AUTOMATION_MODEL,
  DEFAULT_AUTOMATION_TRIGGER_COOLDOWN_MS,
  DEFAULT_AUTOMATION_TRIGGER_DEDUPE_WINDOW_MS,
  type AutomationAgentBoardConfig,
  type AutomationAgentBoardMode,
  type AutomationAgentBoardTransport,
  type AutomationConditionConfig,
  type AutomationConditionFallbackPolicy,
  type AutomationConversationMode,
  type AutomationEventTriggerKind,
  type AutomationExecutionKind,
  type AutomationMissedTriggerPolicy,
  type AutomationOverlapPolicy,
  type AutomationScope,
  type AutomationTriggerSourceConfig,
} from '@harni/types';
import { useI18n } from '../../i18n/useI18n.js';
import { useAgentStore, useShallow } from '../../store/useAgentStore.js';

const CRON_PRESETS = [
  { label: 'Daily 09:00', cron: '0 9 * * *' },
  { label: 'Weekdays 09:00', cron: '0 9 * * 1-5' },
  { label: 'Hourly', cron: '0 * * * *' },
  { label: 'Weekly Mon 09:00', cron: '0 9 * * 1' },
];

const TIMEZONE_OPTIONS = [
  'Asia/Taipei',
  'UTC',
  'Asia/Tokyo',
  'America/Los_Angeles',
  'America/New_York',
  'Europe/London',
];

function splitCommaList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export const AutomationCreateModal: React.FC = () => {
  const { t } = useI18n();
  const {
    automationModalOpen,
    automationEditingId,
    automationDraft,
    templateForModal,
    automations,
    isDraftingAutomation,
    automationError,
    workspaceInfo,
    folders,
    activeFolderId,
    closeAutomationModal,
    draftAutomationFromNL,
    createAutomation,
    createAutomationFromTemplate,
    updateAutomation,
  } = useAgentStore(
    useShallow((s) => ({
      automationModalOpen: s.automationModalOpen,
      automationEditingId: s.automationEditingId,
      automationDraft: s.automationDraft,
      templateForModal: s.automationTemplateForModal,
      automations: s.automations,
      isDraftingAutomation: s.isDraftingAutomation,
      automationError: s.automationError,
      workspaceInfo: s.workspaceInfo,
      folders: s.folders,
      activeFolderId: s.activeFolderId,
      closeAutomationModal: s.closeAutomationModal,
      draftAutomationFromNL: s.draftAutomationFromNL,
      createAutomation: s.createAutomation,
      createAutomationFromTemplate: s.createAutomationFromTemplate,
      updateAutomation: s.updateAutomation,
    })),
  );

  const editingItem = automationEditingId
    ? automations.find((a) => a.id === automationEditingId) ?? null
    : null;
  const activeFolder = folders.find((f) => f.id === activeFolderId);
  const defaultWorkspaceRoot = activeFolder?.path || workspaceInfo?.rootPath || '';

  const [nlInput, setNlInput] = useState('');
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [cronExpression, setCronExpression] = useState('0 9 * * *');
  const [timezone, setTimezone] = useState('Asia/Taipei');
  const [scope, setScope] = useState<AutomationScope>('workspace');
  const [model, setModel] = useState(DEFAULT_AUTOMATION_MODEL);
  const [conversationMode, setConversationMode] = useState<AutomationConversationMode>('new');
  const [executionKind, setExecutionKind] = useState<AutomationExecutionKind>('readonly');
  const [worktreeIsolation, setWorktreeIsolation] = useState(false);
  const [writablePathsText, setWritablePathsText] = useState('');
  const [readonlyPathsText, setReadonlyPathsText] = useState('');
  const [maxRuntimeSec, setMaxRuntimeSec] = useState(DEFAULT_AUTOMATION_MAX_RUNTIME_MS / 1000);
  const [maxIterations, setMaxIterations] = useState(DEFAULT_AUTOMATION_MAX_ITERATIONS);
  const [jitterSec, setJitterSec] = useState(DEFAULT_AUTOMATION_JITTER_MS / 1000);
  const [missedTriggerPolicy, setMissedTriggerPolicy] =
    useState<AutomationMissedTriggerPolicy>('skip');
  const [overlapPolicy, setOverlapPolicy] = useState<AutomationOverlapPolicy>('skip');
  const [maxParallelRuns, setMaxParallelRuns] = useState(DEFAULT_AUTOMATION_MAX_PARALLEL_RUNS);
  const [expiresAtInput, setExpiresAtInput] = useState('');
  const [maxTokensPerRun, setMaxTokensPerRun] = useState(
    DEFAULT_AUTOMATION_BUDGET.maxTokensPerRun,
  );
  const [maxCostUsdPerRun, setMaxCostUsdPerRun] = useState(
    DEFAULT_AUTOMATION_BUDGET.maxCostUsdPerRun,
  );
  const [maxTotalTokens, setMaxTotalTokens] = useState(
    DEFAULT_AUTOMATION_BUDGET.maxTotalTokens,
  );
  const [maxTotalCostUsd, setMaxTotalCostUsd] = useState(
    DEFAULT_AUTOMATION_BUDGET.maxTotalCostUsd,
  );
  const [monthlyMaxTokens, setMonthlyMaxTokens] = useState(
    DEFAULT_AUTOMATION_BUDGET.monthlyMaxTokens,
  );
  const [monthlyMaxCostUsd, setMonthlyMaxCostUsd] = useState(
    DEFAULT_AUTOMATION_BUDGET.monthlyMaxCostUsd,
  );
  const [verificationEnabled, setVerificationEnabled] = useState(true);

  // Agent Board integration (disabled by default; NO token stored here)
  const [boardMode, setBoardMode] = useState<AutomationAgentBoardMode>('disabled');
  const [boardTransport, setBoardTransport] = useState<AutomationAgentBoardTransport>('mcp');
  const [boardSlug, setBoardSlug] = useState('');
  const [boardTemplateId, setBoardTemplateId] = useState('');
  const [boardAssignedAgent, setBoardAssignedAgent] = useState('');
  const [boardRequiresReview, setBoardRequiresReview] = useState(true);

  // Phase 3: Event Triggers (NO inbound secret stored here)
  const [triggersEnabled, setTriggersEnabled] = useState(false);
  const [triggerKinds, setTriggerKinds] = useState<AutomationEventTriggerKind[]>([
    'git_push',
    'webhook',
  ]);
  const [triggerCooldownSec, setTriggerCooldownSec] = useState(
    DEFAULT_AUTOMATION_TRIGGER_COOLDOWN_MS / 1000,
  );
  const [triggerDedupeSec, setTriggerDedupeSec] = useState(
    DEFAULT_AUTOMATION_TRIGGER_DEDUPE_WINDOW_MS / 1000,
  );
  const [triggerBranchPatternsText, setTriggerBranchPatternsText] = useState('');
  const [triggerFilePatternsText, setTriggerFilePatternsText] = useState('');
  const [triggerWebhookEnabled, setTriggerWebhookEnabled] = useState(true);

  // Phase 3: Conditional Automation Gate (Decision Layer pre-check)
  const [conditionEnabled, setConditionEnabled] = useState(false);
  const [conditionRulePrompt, setConditionRulePrompt] = useState('');
  const [conditionWatchPathsText, setConditionWatchPathsText] = useState('');
  const [conditionSkipWhenNoDiff, setConditionSkipWhenNoDiff] = useState(false);
  const [conditionFallbackPolicy, setConditionFallbackPolicy] =
    useState<AutomationConditionFallbackPolicy>('heuristic');
  const [conditionEstTokens, setConditionEstTokens] = useState('');
  const [conditionEstCost, setConditionEstCost] = useState('');

  const [localError, setLocalError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!automationModalOpen) return;
    setLocalError(null);

    if (editingItem) {
      setNlInput('');
      setName(editingItem.name);
      setPrompt(editingItem.prompt);
      setCronExpression(editingItem.cronExpression);
      setTimezone(editingItem.timezone);
      setScope(editingItem.scope);
      setModel(editingItem.model);
      setConversationMode(editingItem.conversationMode);
      setExecutionKind(editingItem.executionKind);
      setWorktreeIsolation(editingItem.worktreeIsolation);
      setWritablePathsText((editingItem.fileScope?.writablePaths ?? []).join(', '));
      setReadonlyPathsText((editingItem.fileScope?.readonlyPaths ?? []).join(', '));
      setMaxRuntimeSec(Math.round(editingItem.maxRuntimeMs / 1000));
      setMaxIterations(editingItem.maxIterations);
      setJitterSec(Math.round(editingItem.jitterMs / 1000));
      setMissedTriggerPolicy(editingItem.missedTriggerPolicy);
      setOverlapPolicy(editingItem.overlapPolicy);
      setMaxParallelRuns(editingItem.maxParallelRuns);
      setExpiresAtInput(
        editingItem.expiresAt ? new Date(editingItem.expiresAt).toISOString().slice(0, 16) : '',
      );
      setMaxTokensPerRun(editingItem.budget.maxTokensPerRun);
      setMaxCostUsdPerRun(editingItem.budget.maxCostUsdPerRun);
      setMaxTotalTokens(editingItem.budget.maxTotalTokens);
      setMaxTotalCostUsd(editingItem.budget.maxTotalCostUsd);
      setMonthlyMaxTokens(
        editingItem.budget.monthlyMaxTokens ?? editingItem.budget.maxTotalTokens,
      );
      setMonthlyMaxCostUsd(
        editingItem.budget.monthlyMaxCostUsd ?? editingItem.budget.maxTotalCostUsd,
      );
      setVerificationEnabled(editingItem.verificationEnabled);
      setBoardMode(editingItem.agentBoard?.mode ?? 'disabled');
      setBoardTransport(editingItem.agentBoard?.transport ?? 'mcp');
      setBoardSlug(editingItem.agentBoard?.boardIdOrSlug ?? '');
      setBoardTemplateId(editingItem.agentBoard?.templateId ?? '');
      setBoardAssignedAgent(editingItem.agentBoard?.assignedAgentId ?? '');
      setBoardRequiresReview(editingItem.agentBoard?.requiresReview ?? true);
      setTriggersEnabled(Boolean(editingItem.triggers?.enabled));
      setTriggerKinds(
        editingItem.triggers?.kinds?.length
          ? editingItem.triggers.kinds
          : ['git_push', 'webhook'],
      );
      setTriggerCooldownSec(
        Math.round(
          (editingItem.triggers?.cooldownMs ?? DEFAULT_AUTOMATION_TRIGGER_COOLDOWN_MS) / 1000,
        ),
      );
      setTriggerDedupeSec(
        Math.round(
          (editingItem.triggers?.dedupeWindowMs ?? DEFAULT_AUTOMATION_TRIGGER_DEDUPE_WINDOW_MS) /
            1000,
        ),
      );
      setTriggerBranchPatternsText((editingItem.triggers?.branchPatterns ?? []).join(', '));
      setTriggerFilePatternsText((editingItem.triggers?.filePatterns ?? []).join(', '));
      setTriggerWebhookEnabled(editingItem.triggers?.webhookEnabled ?? true);
      setConditionEnabled(Boolean(editingItem.condition?.enabled));
      setConditionRulePrompt(editingItem.condition?.rulePrompt ?? '');
      setConditionWatchPathsText((editingItem.condition?.watchPaths ?? []).join(', '));
      setConditionSkipWhenNoDiff(Boolean(editingItem.condition?.skipWhenNoDiff));
      setConditionFallbackPolicy(editingItem.condition?.fallbackPolicy ?? 'heuristic');
      setConditionEstTokens(
        editingItem.condition?.estimatedTokensPerRun !== undefined
          ? String(editingItem.condition.estimatedTokensPerRun)
          : '',
      );
      setConditionEstCost(
        editingItem.condition?.estimatedCostUsdPerRun !== undefined
          ? String(editingItem.condition.estimatedCostUsdPerRun)
          : '',
      );
      return;
    }

    if (templateForModal) {
      setNlInput('');
      setName(templateForModal.name);
      setPrompt(templateForModal.prompt);
      setCronExpression(templateForModal.recommendedCron);
      setTimezone(templateForModal.recommendedTimezone);
      setScope('workspace');
      setModel(DEFAULT_AUTOMATION_MODEL);
      setConversationMode('new');
      setExecutionKind(templateForModal.executionKind);
      setWorktreeIsolation(templateForModal.worktreeIsolation);
      setWritablePathsText((templateForModal.fileScope?.writablePaths ?? []).join(', '));
      setReadonlyPathsText((templateForModal.fileScope?.readonlyPaths ?? []).join(', '));
      setMaxRuntimeSec(Math.round(templateForModal.defaultMaxRuntimeMs / 1000));
      setMaxIterations(templateForModal.defaultMaxIterations);
      setJitterSec(DEFAULT_AUTOMATION_JITTER_MS / 1000);
      setMissedTriggerPolicy('skip');
      setOverlapPolicy('skip');
      setMaxParallelRuns(DEFAULT_AUTOMATION_MAX_PARALLEL_RUNS);
      setExpiresAtInput('');
      setMaxTokensPerRun(templateForModal.defaultBudget.maxTokensPerRun);
      setMaxCostUsdPerRun(templateForModal.defaultBudget.maxCostUsdPerRun);
      setMaxTotalTokens(templateForModal.defaultBudget.maxTotalTokens);
      setMaxTotalCostUsd(templateForModal.defaultBudget.maxTotalCostUsd);
      setMonthlyMaxTokens(templateForModal.defaultBudget.monthlyMaxTokens);
      setMonthlyMaxCostUsd(templateForModal.defaultBudget.monthlyMaxCostUsd);
      setVerificationEnabled(templateForModal.verificationEnabled);
      setBoardMode('disabled');
      setBoardTransport('mcp');
      setBoardSlug('');
      setBoardTemplateId('');
      setBoardAssignedAgent('');
      setBoardRequiresReview(true);
      setTriggersEnabled(false);
      setTriggerKinds(['git_push', 'webhook']);
      setTriggerCooldownSec(DEFAULT_AUTOMATION_TRIGGER_COOLDOWN_MS / 1000);
      setTriggerDedupeSec(DEFAULT_AUTOMATION_TRIGGER_DEDUPE_WINDOW_MS / 1000);
      setTriggerBranchPatternsText('');
      setTriggerFilePatternsText('');
      setTriggerWebhookEnabled(true);
      setConditionEnabled(false);
      setConditionRulePrompt('');
      setConditionWatchPathsText('');
      setConditionSkipWhenNoDiff(false);
      setConditionFallbackPolicy('heuristic');
      setConditionEstTokens('');
      setConditionEstCost('');
      return;
    }

    if (automationDraft) {
      setName(automationDraft.name);
      setPrompt(automationDraft.prompt);
      setCronExpression(automationDraft.cronExpression);
      setTimezone(automationDraft.timezone);
      setScope(automationDraft.scope);
      setModel(automationDraft.model);
      setConversationMode(automationDraft.conversationMode);
      setExecutionKind(automationDraft.executionKind);
      setWorktreeIsolation(automationDraft.worktreeIsolation);
      setMaxRuntimeSec(Math.round(automationDraft.maxRuntimeMs / 1000));
      setMaxIterations(automationDraft.maxIterations);
      setJitterSec(Math.round(automationDraft.jitterMs / 1000));
      setMissedTriggerPolicy(automationDraft.missedTriggerPolicy);
      setOverlapPolicy(automationDraft.overlapPolicy);
      setMaxParallelRuns(automationDraft.maxParallelRuns);
      setMaxTokensPerRun(automationDraft.budget.maxTokensPerRun);
      setMaxCostUsdPerRun(automationDraft.budget.maxCostUsdPerRun);
      setMaxTotalTokens(automationDraft.budget.maxTotalTokens);
      setMaxTotalCostUsd(automationDraft.budget.maxTotalCostUsd);
      setMonthlyMaxTokens(
        automationDraft.budget.monthlyMaxTokens ?? automationDraft.budget.maxTotalTokens,
      );
      setMonthlyMaxCostUsd(
        automationDraft.budget.monthlyMaxCostUsd ?? automationDraft.budget.maxTotalCostUsd,
      );
      setVerificationEnabled(automationDraft.verificationEnabled);
      setExpiresAtInput('');
      setWritablePathsText('');
      setReadonlyPathsText('');
      setBoardMode('disabled');
      setBoardTransport('mcp');
      setBoardSlug('');
      setBoardTemplateId('');
      setBoardAssignedAgent('');
      setBoardRequiresReview(true);
      setTriggersEnabled(false);
      setTriggerKinds(['git_push', 'webhook']);
      setTriggerCooldownSec(DEFAULT_AUTOMATION_TRIGGER_COOLDOWN_MS / 1000);
      setTriggerDedupeSec(DEFAULT_AUTOMATION_TRIGGER_DEDUPE_WINDOW_MS / 1000);
      setTriggerBranchPatternsText('');
      setTriggerFilePatternsText('');
      setTriggerWebhookEnabled(true);
      setConditionEnabled(false);
      setConditionRulePrompt('');
      setConditionWatchPathsText('');
      setConditionSkipWhenNoDiff(false);
      setConditionFallbackPolicy('heuristic');
      setConditionEstTokens('');
      setConditionEstCost('');
      return;
    }

    setNlInput('');
    setName('');
    setPrompt('');
    setCronExpression('0 9 * * *');
    setTimezone('Asia/Taipei');
    setScope('workspace');
    setModel(DEFAULT_AUTOMATION_MODEL);
    setConversationMode('new');
    setExecutionKind('readonly');
    setWorktreeIsolation(false);
    setWritablePathsText('');
    setReadonlyPathsText('');
    setMaxRuntimeSec(DEFAULT_AUTOMATION_MAX_RUNTIME_MS / 1000);
    setMaxIterations(DEFAULT_AUTOMATION_MAX_ITERATIONS);
    setJitterSec(DEFAULT_AUTOMATION_JITTER_MS / 1000);
    setMissedTriggerPolicy('skip');
    setOverlapPolicy('skip');
    setMaxParallelRuns(DEFAULT_AUTOMATION_MAX_PARALLEL_RUNS);
    setExpiresAtInput('');
    setMaxTokensPerRun(DEFAULT_AUTOMATION_BUDGET.maxTokensPerRun);
    setMaxCostUsdPerRun(DEFAULT_AUTOMATION_BUDGET.maxCostUsdPerRun);
    setMaxTotalTokens(DEFAULT_AUTOMATION_BUDGET.maxTotalTokens);
    setMaxTotalCostUsd(DEFAULT_AUTOMATION_BUDGET.maxTotalCostUsd);
    setMonthlyMaxTokens(DEFAULT_AUTOMATION_BUDGET.monthlyMaxTokens);
    setMonthlyMaxCostUsd(DEFAULT_AUTOMATION_BUDGET.monthlyMaxCostUsd);
    setVerificationEnabled(true);
    setBoardMode('disabled');
    setBoardTransport('mcp');
    setBoardSlug('');
    setBoardTemplateId('');
    setBoardAssignedAgent('');
    setBoardRequiresReview(true);
    setTriggersEnabled(false);
    setTriggerKinds(['git_push', 'webhook']);
    setTriggerCooldownSec(DEFAULT_AUTOMATION_TRIGGER_COOLDOWN_MS / 1000);
    setTriggerDedupeSec(DEFAULT_AUTOMATION_TRIGGER_DEDUPE_WINDOW_MS / 1000);
    setTriggerBranchPatternsText('');
    setTriggerFilePatternsText('');
    setTriggerWebhookEnabled(true);
    setConditionEnabled(false);
    setConditionRulePrompt('');
    setConditionWatchPathsText('');
    setConditionSkipWhenNoDiff(false);
    setConditionFallbackPolicy('heuristic');
    setConditionEstTokens('');
    setConditionEstCost('');
  }, [automationModalOpen, editingItem, templateForModal, automationDraft]);

  if (!automationModalOpen) return null;

  const handleParseNL = async () => {
    if (!nlInput.trim()) return;
    setLocalError(null);
    await draftAutomationFromNL(nlInput.trim(), timezone);
  };

  const handleExecutionKindChange = (nextKind: AutomationExecutionKind) => {
    setExecutionKind(nextKind);
    if (nextKind === 'write' && !editingItem) {
      setWorktreeIsolation(true);
    }
  };

  const handleToggleTriggerKind = (kind: AutomationEventTriggerKind) => {
    setTriggerKinds((prev) =>
      prev.includes(kind) ? prev.filter((k) => k !== kind) : [...prev, kind],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !prompt.trim() || !cronExpression.trim()) {
      setLocalError(t('automations.modal.requiredFieldsError'));
      return;
    }

    setLocalError(null);
    setIsSubmitting(true);

    const writablePaths = splitCommaList(writablePathsText);
    const readonlyPaths = splitCommaList(readonlyPathsText);
    const fileScope =
      writablePaths.length > 0 || readonlyPaths.length > 0
        ? {
            ...(writablePaths.length > 0 ? { writablePaths } : {}),
            ...(readonlyPaths.length > 0 ? { readonlyPaths } : {}),
          }
        : undefined;

    const expiresAt = expiresAtInput.trim() ? new Date(expiresAtInput).getTime() : null;

    const agentBoard: AutomationAgentBoardConfig = {
      mode: boardMode,
      ...(boardMode !== 'disabled'
        ? {
            transport: boardTransport,
            ...(boardSlug.trim() ? { boardIdOrSlug: boardSlug.trim() } : {}),
            ...(boardTemplateId.trim() ? { templateId: boardTemplateId.trim() } : {}),
            ...(boardAssignedAgent.trim() ? { assignedAgentId: boardAssignedAgent.trim() } : {}),
            requiresReview: boardRequiresReview,
          }
        : {}),
    };

    const budget = {
      maxTokensPerRun: Math.max(
        1,
        Math.round(Number(maxTokensPerRun) || DEFAULT_AUTOMATION_BUDGET.maxTokensPerRun),
      ),
      maxCostUsdPerRun: Math.max(
        0.0001,
        Number(maxCostUsdPerRun) || DEFAULT_AUTOMATION_BUDGET.maxCostUsdPerRun,
      ),
      maxTotalTokens: Math.max(
        1,
        Math.round(Number(maxTotalTokens) || DEFAULT_AUTOMATION_BUDGET.maxTotalTokens),
      ),
      maxTotalCostUsd: Math.max(
        0.0001,
        Number(maxTotalCostUsd) || DEFAULT_AUTOMATION_BUDGET.maxTotalCostUsd,
      ),
      monthlyMaxTokens: Math.max(
        1,
        Math.round(Number(monthlyMaxTokens) || DEFAULT_AUTOMATION_BUDGET.monthlyMaxTokens),
      ),
      monthlyMaxCostUsd: Math.max(
        0.0001,
        Number(monthlyMaxCostUsd) || DEFAULT_AUTOMATION_BUDGET.monthlyMaxCostUsd,
      ),
    };

    const branchPatterns = splitCommaList(triggerBranchPatternsText);
    const filePatterns = splitCommaList(triggerFilePatternsText);
    const triggersConfig: AutomationTriggerSourceConfig | undefined =
      triggersEnabled || editingItem?.triggers
        ? {
            enabled: triggersEnabled,
            kinds: triggerKinds,
            cooldownMs: Math.max(0, Math.round(Number(triggerCooldownSec) || 0) * 1000),
            dedupeWindowMs: Math.max(0, Math.round(Number(triggerDedupeSec) || 0) * 1000),
            ...(branchPatterns.length > 0 ? { branchPatterns } : {}),
            ...(filePatterns.length > 0 ? { filePatterns } : {}),
            webhookEnabled: triggerWebhookEnabled,
          }
        : undefined;

    const watchPaths = splitCommaList(conditionWatchPathsText);
    const parsedEstTokens = Number(conditionEstTokens);
    const parsedEstCost = Number(conditionEstCost);
    const conditionConfig: AutomationConditionConfig | undefined =
      conditionEnabled || editingItem?.condition
        ? {
            enabled: conditionEnabled,
            rulePrompt: conditionRulePrompt.trim(),
            ...(watchPaths.length > 0 ? { watchPaths } : {}),
            skipWhenNoDiff: conditionSkipWhenNoDiff,
            fallbackPolicy: conditionFallbackPolicy,
            ...(conditionEstTokens.trim() &&
            Number.isFinite(parsedEstTokens) &&
            parsedEstTokens > 0
              ? { estimatedTokensPerRun: Math.round(parsedEstTokens) }
              : {}),
            ...(conditionEstCost.trim() && Number.isFinite(parsedEstCost) && parsedEstCost > 0
              ? { estimatedCostUsdPerRun: Number(parsedEstCost.toFixed(6)) }
              : {}),
          }
        : undefined;

    try {
      if (editingItem) {
        await updateAutomation(editingItem.id, {
          name: name.trim(),
          prompt,
          cronExpression: cronExpression.trim(),
          timezone: timezone.trim() || 'UTC',
          scope,
          model: model.trim() || DEFAULT_AUTOMATION_MODEL,
          conversationMode,
          executionKind,
          worktreeIsolation,
          maxRuntimeMs: Math.max(5, Number(maxRuntimeSec) || 300) * 1000,
          maxIterations: Math.max(1, Math.round(Number(maxIterations) || 50)),
          jitterMs: Math.max(0, Number(jitterSec) || 0) * 1000,
          missedTriggerPolicy,
          overlapPolicy,
          maxParallelRuns: Math.max(1, Math.round(Number(maxParallelRuns) || 1)),
          expiresAt,
          budget,
          verificationEnabled,
          fileScope: fileScope ?? null,
          agentBoard: boardMode === 'disabled' ? null : agentBoard,
          triggers: triggersConfig ?? null,
          condition: conditionConfig ?? null,
        });
      } else if (templateForModal) {
        await createAutomationFromTemplate({
          templateId: templateForModal.id,
          workspaceRoot: defaultWorkspaceRoot || '.',
          name: name.trim(),
          prompt,
          cronExpression: cronExpression.trim(),
          timezone: timezone.trim() || 'UTC',
          scope,
          model: model.trim() || DEFAULT_AUTOMATION_MODEL,
          conversationMode,
          budget,
          maxIterations: Math.max(1, Math.round(Number(maxIterations) || 50)),
          maxRuntimeMs: Math.max(5, Number(maxRuntimeSec) || 300) * 1000,
          ...(boardMode !== 'disabled' ? { agentBoard } : {}),
        });
      } else {
        await createAutomation({
          name: name.trim(),
          prompt,
          cronExpression: cronExpression.trim(),
          timezone: timezone.trim() || 'UTC',
          scope,
          model: model.trim() || DEFAULT_AUTOMATION_MODEL,
          conversationMode,
          executionKind,
          worktreeIsolation,
          maxRuntimeMs: Math.max(5, Number(maxRuntimeSec) || 300) * 1000,
          maxIterations: Math.max(1, Math.round(Number(maxIterations) || 50)),
          jitterMs: Math.max(0, Number(jitterSec) || 0) * 1000,
          missedTriggerPolicy,
          overlapPolicy,
          maxParallelRuns: Math.max(1, Math.round(Number(maxParallelRuns) || 1)),
          expiresAt,
          budget,
          verificationEnabled,
          workspaceRoot: defaultWorkspaceRoot || '.',
          ...(fileScope ? { fileScope } : {}),
          ...(boardMode !== 'disabled' ? { agentBoard } : {}),
          ...(triggersConfig ? { triggers: triggersConfig } : {}),
          ...(conditionConfig ? { condition: conditionConfig } : {}),
        });
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      data-testid="automation-create-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 backdrop-blur-sm"
    >
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-ag-border bg-ag-panel shadow-2xl">
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-ag-border px-4 sm:px-5 py-3">
          <div className="flex items-center space-x-2 min-w-0">
            <Sparkles className="h-4 w-4 text-ag-primary shrink-0" />
            <h2 className="truncate text-sm font-semibold text-ag-textPrimary">
              {editingItem
                ? t('automations.modal.editTitle')
                : templateForModal
                  ? `${t('automations.modal.templateTitle')}: ${templateForModal.name}`
                  : t('automations.modal.createTitle')}
            </h2>
          </div>
          <button
            type="button"
            onClick={closeAutomationModal}
            aria-label={t('automations.actions.cancel')}
            className="rounded-lg p-1 text-ag-textMuted hover:bg-ag-sidebar hover:text-ag-textPrimary cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {!editingItem && (
            <div className="flex items-start space-x-2 rounded-xl border border-amber-400/40 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-300">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{t('automations.modal.pausedBanner')}</span>
            </div>
          )}

          {templateForModal && (
            <div className="flex items-start space-x-2 rounded-xl border border-indigo-400/30 bg-indigo-500/10 px-3 py-2.5 text-xs text-indigo-800 dark:text-indigo-200">
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
              <div className="space-y-1 min-w-0">
                <div>{t('automations.modal.templateGrantsBanner')}</div>
                <div className="flex flex-wrap gap-1">
                  {templateForModal.recommendedGrants.map((rg, idx) => (
                    <span
                      key={idx}
                      className="rounded border border-indigo-400/30 bg-ag-panel px-1.5 py-0.5 font-mono text-[10px]"
                    >
                      {rg.kind === 'command'
                        ? `cmd: ${rg.commandPattern}`
                        : rg.pathPattern
                          ? `${rg.toolName}(${rg.pathPattern})`
                          : rg.toolName}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Natural Language Quick Draft */}
          {!editingItem && !templateForModal && (
            <div className="rounded-xl border border-ag-border bg-ag-sidebar/70 p-3 space-y-2">
              <label className="block text-xs font-medium text-ag-textPrimary">
                {t('automations.modal.nlLabel')}
              </label>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <input
                  data-testid="automation-nl-input"
                  type="text"
                  value={nlInput}
                  onChange={(e) => setNlInput(e.target.value)}
                  placeholder={t('automations.modal.nlPlaceholder')}
                  className="flex-1 rounded-lg border border-ag-border bg-ag-panel px-3 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
                />
                <button
                  type="button"
                  data-testid="automation-nl-parse-btn"
                  disabled={isDraftingAutomation || !nlInput.trim()}
                  onClick={handleParseNL}
                  className="rounded-lg bg-ag-primary px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer shrink-0"
                >
                  {isDraftingAutomation
                    ? t('automations.actions.parsing')
                    : t('automations.actions.parseDraft')}
                </button>
              </div>
              {automationDraft && (
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-ag-textSecondary">
                  <span
                    data-testid="automation-draft-parser-badge"
                    className="rounded-full border border-ag-primary/30 bg-ag-primaryLight px-2 py-0.5 font-medium text-ag-primary"
                  >
                    {t('automations.modal.parserSourceLabel', {
                      source:
                        automationDraft.parserSource === 'decision_model'
                          ? t('automations.badges.decisionModel')
                          : t('automations.badges.heuristic'),
                    })}
                  </span>
                  <span className="rounded-full border border-ag-border bg-ag-panel px-2 py-0.5">
                    {automationDraft.promptSource === 'llm'
                      ? t('automations.badges.llmPrompt')
                      : t('automations.badges.templatePrompt')}
                  </span>
                </div>
              )}
            </div>
          )}

          {(localError || automationError) && (
            <div className="rounded-lg border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {localError || automationError}
            </div>
          )}

          {/* Basic Fields */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-ag-textSecondary">
                {t('automations.modal.nameLabel')}
              </label>
              <input
                data-testid="automation-name-input"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('automations.modal.namePlaceholder')}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-3 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-ag-textSecondary">
                {t('automations.modal.modelLabel')}
              </label>
              <input
                data-testid="automation-model-input"
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-3 py-1.5 font-mono text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              />
            </div>
          </div>

          {/* Verbatim Prompt */}
          <div>
            <div className="mb-1 flex flex-wrap items-center justify-between gap-1">
              <label className="text-xs font-medium text-ag-textSecondary">
                {t('automations.modal.promptLabel')}
              </label>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                {t('automations.badges.verbatim')}
              </span>
            </div>
            <textarea
              data-testid="automation-prompt-input"
              rows={5}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              className="w-full rounded-lg border border-ag-border bg-ag-bg p-2.5 font-mono text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
            />
            <p className="mt-1 text-[11px] text-ag-textMuted">{t('automations.modal.promptHint')}</p>
          </div>

          {/* Schedule & Timezone */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-ag-textSecondary">
                {t('automations.modal.cronLabel')}
              </label>
              <input
                data-testid="automation-cron-input"
                type="text"
                value={cronExpression}
                onChange={(e) => setCronExpression(e.target.value)}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-3 py-1.5 font-mono text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-ag-textSecondary">
                {t('automations.modal.timezoneLabel')}
              </label>
              <select
                data-testid="automation-timezone-select"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              >
                {TIMEZONE_OPTIONS.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
                {!TIMEZONE_OPTIONS.includes(timezone) && <option value={timezone}>{timezone}</option>}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-ag-textSecondary">
                {t('automations.modal.scopeLabel')}
              </label>
              <select
                value={scope}
                onChange={(e) => setScope(e.target.value as AutomationScope)}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              >
                <option value="workspace">{t('automations.badges.workspaceScope')}</option>
                <option value="global">{t('automations.badges.globalScope')}</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ag-textMuted">
            <span>{t('automations.modal.presetsLabel')}</span>
            {CRON_PRESETS.map((preset) => (
              <button
                key={preset.cron}
                type="button"
                onClick={() => setCronExpression(preset.cron)}
                className="rounded-md border border-ag-border bg-ag-sidebar px-2 py-0.5 font-mono text-[10px] text-ag-textSecondary hover:border-ag-primary hover:text-ag-primary cursor-pointer"
              >
                {preset.label} ({preset.cron})
              </button>
            ))}
          </div>

          {/* Execution & Isolation */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-ag-textSecondary">
                {t('automations.modal.executionKindLabel')}
              </label>
              <select
                value={executionKind}
                disabled={Boolean(templateForModal)}
                onChange={(e) => handleExecutionKindChange(e.target.value as AutomationExecutionKind)}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary disabled:opacity-60"
              >
                <option value="readonly">{t('automations.badges.readonly')}</option>
                <option value="write">{t('automations.badges.write')}</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-ag-textSecondary">
                {t('automations.modal.conversationModeLabel')}
              </label>
              <select
                value={conversationMode}
                onChange={(e) => setConversationMode(e.target.value as AutomationConversationMode)}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              >
                <option value="new">{t('automations.details.conversationNew')}</option>
                <option value="reuse">{t('automations.details.conversationReuse')}</option>
              </select>
            </div>
          </div>

          <div className="flex flex-col space-y-1.5">
            <label className="flex items-center space-x-2 text-xs text-ag-textPrimary cursor-pointer">
              <input
                type="checkbox"
                checked={worktreeIsolation}
                disabled={Boolean(templateForModal)}
                onChange={(e) => setWorktreeIsolation(e.target.checked)}
                className="rounded border-ag-border"
              />
              <span>{t('automations.modal.worktreeLabel')}</span>
            </label>
            <label className="flex items-center space-x-2 text-xs text-ag-textPrimary cursor-pointer">
              <input
                type="checkbox"
                checked={verificationEnabled}
                disabled={Boolean(templateForModal)}
                onChange={(e) => setVerificationEnabled(e.target.checked)}
                className="rounded border-ag-border"
              />
              <span>{t('automations.modal.verificationEnabledLabel')}</span>
            </label>
          </div>

          {/* File Scope */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-ag-textSecondary">
                {t('automations.modal.writablePathsLabel')}
              </label>
              <input
                type="text"
                value={writablePathsText}
                onChange={(e) => setWritablePathsText(e.target.value)}
                placeholder="reports/**, docs/**"
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-3 py-1.5 font-mono text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-ag-textSecondary">
                {t('automations.modal.readonlyPathsLabel')}
              </label>
              <input
                type="text"
                value={readonlyPathsText}
                onChange={(e) => setReadonlyPathsText(e.target.value)}
                placeholder="package.json, .github/**"
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-3 py-1.5 font-mono text-xs text-ag-textPrimary outline-none focus:border-ag-primary"
              />
            </div>
          </div>

          {/* Policies & Limits */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.modal.maxRuntimeSecLabel')}
              </label>
              <input
                type="number"
                min={5}
                value={maxRuntimeSec}
                onChange={(e) => setMaxRuntimeSec(Number(e.target.value))}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.modal.maxIterationsLabel')}
              </label>
              <input
                data-testid="automation-max-iterations-input"
                type="number"
                min={1}
                value={maxIterations}
                onChange={(e) => setMaxIterations(Number(e.target.value))}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.modal.jitterSecLabel')}
              </label>
              <input
                type="number"
                min={0}
                value={jitterSec}
                onChange={(e) => setJitterSec(Number(e.target.value))}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.modal.maxParallelLabel')}
              </label>
              <input
                type="number"
                min={1}
                max={5}
                value={maxParallelRuns}
                onChange={(e) => setMaxParallelRuns(Number(e.target.value))}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.modal.missedPolicyLabel')}
              </label>
              <select
                value={missedTriggerPolicy}
                onChange={(e) =>
                  setMissedTriggerPolicy(e.target.value as AutomationMissedTriggerPolicy)
                }
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 text-xs text-ag-textPrimary"
              >
                <option value="skip">skip</option>
                <option value="catch_up_once">catch_up_once</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.modal.overlapPolicyLabel')}
              </label>
              <select
                value={overlapPolicy}
                onChange={(e) => setOverlapPolicy(e.target.value as AutomationOverlapPolicy)}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 text-xs text-ag-textPrimary"
              >
                <option value="skip">skip</option>
                <option value="queue">queue</option>
                <option value="parallel">parallel</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.modal.expiresAtLabel')}
              </label>
              <input
                type="datetime-local"
                value={expiresAtInput}
                onChange={(e) => setExpiresAtInput(e.target.value)}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
              />
            </div>
          </div>

          {/* Required Monthly + Per-Run Budget Caps */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.modal.monthlyMaxTokensLabel')}
              </label>
              <input
                data-testid="automation-monthly-max-tokens-input"
                type="number"
                min={1}
                required
                value={monthlyMaxTokens}
                onChange={(e) => setMonthlyMaxTokens(Number(e.target.value))}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.modal.monthlyMaxCostLabel')}
              </label>
              <input
                data-testid="automation-monthly-max-cost-input"
                type="number"
                min={0.0001}
                step={0.1}
                required
                value={monthlyMaxCostUsd}
                onChange={(e) => setMonthlyMaxCostUsd(Number(e.target.value))}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.modal.maxTokensPerRunLabel')}
              </label>
              <input
                type="number"
                min={1}
                value={maxTokensPerRun}
                onChange={(e) => setMaxTokensPerRun(Number(e.target.value))}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.modal.maxCostPerRunLabel')}
              </label>
              <input
                type="number"
                min={0.0001}
                step={0.01}
                value={maxCostUsdPerRun}
                onChange={(e) => setMaxCostUsdPerRun(Number(e.target.value))}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.modal.maxTotalTokensLabel')}
              </label>
              <input
                type="number"
                min={1}
                value={maxTotalTokens}
                onChange={(e) => setMaxTotalTokens(Number(e.target.value))}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                {t('automations.modal.maxTotalCostLabel')}
              </label>
              <input
                type="number"
                min={0.0001}
                step={0.1}
                value={maxTotalCostUsd}
                onChange={(e) => setMaxTotalCostUsd(Number(e.target.value))}
                className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
              />
            </div>
          </div>

          {/* Phase 3: Event Triggers */}
          {!templateForModal && (
            <div className="rounded-xl border border-ag-border bg-ag-sidebar/50 p-3 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-ag-textPrimary">
                <Zap className="h-3.5 w-3.5 text-ag-primary" />
                <span>{t('automations.modal.triggersHeading')}</span>
              </div>
              <label className="flex items-center gap-2 text-xs text-ag-textPrimary cursor-pointer">
                <input
                  data-testid="automation-triggers-enable"
                  type="checkbox"
                  checked={triggersEnabled}
                  onChange={(e) => setTriggersEnabled(e.target.checked)}
                  className="rounded border-ag-border"
                />
                <span>{t('automations.modal.triggersEnableLabel')}</span>
              </label>

              {triggersEnabled && (
                <div className="space-y-2.5 pt-1">
                  <div>
                    <div className="mb-1 text-[11px] font-medium text-ag-textSecondary">
                      {t('automations.modal.triggerKindsLabel')}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {AUTOMATION_EVENT_TRIGGER_KINDS.map((kind) => (
                        <label
                          key={kind}
                          className="inline-flex items-center gap-1.5 rounded-md border border-ag-border bg-ag-bg px-2.5 py-1 text-[11px] font-mono text-ag-textPrimary cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={triggerKinds.includes(kind)}
                            onChange={() => handleToggleTriggerKind(kind)}
                            className="rounded border-ag-border"
                          />
                          <span>{kind}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                        {t('automations.modal.cooldownSecLabel')}
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={triggerCooldownSec}
                        onChange={(e) => setTriggerCooldownSec(Number(e.target.value))}
                        className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                        {t('automations.modal.dedupeSecLabel')}
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={triggerDedupeSec}
                        onChange={(e) => setTriggerDedupeSec(Number(e.target.value))}
                        className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                        {t('automations.modal.branchPatternsLabel')}
                      </label>
                      <input
                        type="text"
                        value={triggerBranchPatternsText}
                        onChange={(e) => setTriggerBranchPatternsText(e.target.value)}
                        placeholder="main, release/*"
                        className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                        {t('automations.modal.filePatternsLabel')}
                      </label>
                      <input
                        type="text"
                        value={triggerFilePatternsText}
                        onChange={(e) => setTriggerFilePatternsText(e.target.value)}
                        placeholder="src/**, packages/**"
                        className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
                      />
                    </div>
                  </div>

                  <label className="flex items-center gap-2 text-[11px] text-ag-textPrimary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={triggerWebhookEnabled}
                      onChange={(e) => setTriggerWebhookEnabled(e.target.checked)}
                      className="rounded border-ag-border"
                    />
                    <span>{t('automations.modal.webhookEnabledLabel')}</span>
                  </label>
                  <p className="text-[10px] text-amber-700 dark:text-amber-300">
                    {t('automations.modal.triggersSecretHint')}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Phase 3: Conditional Automation Gate (Decision Layer Pre-Check) */}
          {!templateForModal && (
            <div className="rounded-xl border border-ag-border bg-ag-sidebar/50 p-3 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-ag-textPrimary">
                <Sparkles className="h-3.5 w-3.5 text-ag-primary" />
                <span>{t('automations.modal.conditionHeading')}</span>
              </div>
              <label className="flex items-center gap-2 text-xs text-ag-textPrimary cursor-pointer">
                <input
                  data-testid="automation-condition-enable"
                  type="checkbox"
                  checked={conditionEnabled}
                  onChange={(e) => setConditionEnabled(e.target.checked)}
                  className="rounded border-ag-border"
                />
                <span>{t('automations.modal.conditionEnableLabel')}</span>
              </label>

              {conditionEnabled && (
                <div className="space-y-2.5 pt-1">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                      {t('automations.modal.conditionRuleLabel')}
                    </label>
                    <textarea
                      data-testid="automation-condition-rule"
                      rows={2}
                      value={conditionRulePrompt}
                      onChange={(e) => setConditionRulePrompt(e.target.value)}
                      placeholder={t('automations.modal.conditionRulePlaceholder')}
                      className="w-full rounded-lg border border-ag-border bg-ag-bg p-2 font-mono text-xs text-ag-textPrimary"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                        {t('automations.modal.conditionWatchPathsLabel')}
                      </label>
                      <input
                        data-testid="automation-condition-watch-paths"
                        type="text"
                        value={conditionWatchPathsText}
                        onChange={(e) => setConditionWatchPathsText(e.target.value)}
                        placeholder="src/**, apps/**"
                        className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                        {t('automations.modal.conditionFallbackLabel')}
                      </label>
                      <select
                        value={conditionFallbackPolicy}
                        onChange={(e) =>
                          setConditionFallbackPolicy(
                            e.target.value as AutomationConditionFallbackPolicy,
                          )
                        }
                        className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 text-xs text-ag-textPrimary"
                      >
                        <option value="heuristic">
                          {t('automations.modal.conditionFallbackHeuristic')}
                        </option>
                        <option value="run">{t('automations.modal.conditionFallbackRun')}</option>
                        <option value="skip">{t('automations.modal.conditionFallbackSkip')}</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                        {t('automations.modal.conditionEstTokensLabel')}
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={conditionEstTokens}
                        onChange={(e) => setConditionEstTokens(e.target.value)}
                        placeholder="2500"
                        className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                        {t('automations.modal.conditionEstCostLabel')}
                      </label>
                      <input
                        type="number"
                        min={0.0001}
                        step={0.001}
                        value={conditionEstCost}
                        onChange={(e) => setConditionEstCost(e.target.value)}
                        placeholder="0.05"
                        className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
                      />
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-[11px] text-ag-textPrimary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={conditionSkipWhenNoDiff}
                      onChange={(e) => setConditionSkipWhenNoDiff(e.target.checked)}
                      className="rounded border-ag-border"
                    />
                    <span>{t('automations.modal.conditionSkipNoDiffLabel')}</span>
                  </label>
                </div>
              )}
            </div>
          )}

          {/* Agent Board Integration (Disabled by default; NO token stored here) */}
          <div className="rounded-xl border border-ag-border bg-ag-sidebar/50 p-3 space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-ag-textPrimary">
              <Kanban className="h-3.5 w-3.5 text-ag-primary" />
              <span>{t('automations.agentBoard.heading')}</span>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                  {t('automations.agentBoard.modeLabel')}
                </label>
                <select
                  value={boardMode}
                  onChange={(e) => setBoardMode(e.target.value as AutomationAgentBoardMode)}
                  className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 text-xs text-ag-textPrimary"
                >
                  <option value="disabled">{t('automations.agentBoard.modeDisabled')}</option>
                  <option value="board_only">{t('automations.agentBoard.modeBoardOnly')}</option>
                  <option value="both">{t('automations.agentBoard.modeBoth')}</option>
                </select>
              </div>
              {boardMode !== 'disabled' && (
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                    {t('automations.agentBoard.transportLabel')}
                  </label>
                  <select
                    value={boardTransport}
                    onChange={(e) =>
                      setBoardTransport(e.target.value as AutomationAgentBoardTransport)
                    }
                    className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 text-xs text-ag-textPrimary"
                  >
                    <option value="mcp">MCP</option>
                    <option value="http">HTTP JSON-RPC</option>
                  </select>
                </div>
              )}
            </div>

            {boardMode !== 'disabled' && (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                    {t('automations.agentBoard.boardSlugLabel')}
                  </label>
                  <input
                    type="text"
                    value={boardSlug}
                    onChange={(e) => setBoardSlug(e.target.value)}
                    placeholder="harni-dev"
                    className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                    {t('automations.agentBoard.templateIdLabel')}
                  </label>
                  <input
                    type="text"
                    value={boardTemplateId}
                    onChange={(e) => setBoardTemplateId(e.target.value)}
                    className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-ag-textSecondary">
                    {t('automations.agentBoard.assignedAgentLabel')}
                  </label>
                  <input
                    type="text"
                    value={boardAssignedAgent}
                    onChange={(e) => setBoardAssignedAgent(e.target.value)}
                    placeholder="harni-agent"
                    className="w-full rounded-lg border border-ag-border bg-ag-bg px-2.5 py-1.5 font-mono text-xs text-ag-textPrimary"
                  />
                </div>
                <label className="sm:col-span-3 flex items-center gap-2 text-[11px] text-ag-textPrimary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={boardRequiresReview}
                    onChange={(e) => setBoardRequiresReview(e.target.checked)}
                    className="rounded border-ag-border"
                  />
                  <span>{t('automations.agentBoard.requiresReviewLabel')}</span>
                </label>
                <p className="sm:col-span-3 text-[10px] text-amber-700 dark:text-amber-300">
                  {t('automations.agentBoard.tokenWarning')}
                </p>
              </div>
            )}
          </div>

          {/* Footer Buttons */}
          <div className="flex items-center justify-end space-x-2 border-t border-ag-border pt-3">
            <button
              type="button"
              onClick={closeAutomationModal}
              className="rounded-lg border border-ag-border bg-ag-panel px-3 py-1.5 text-xs font-medium text-ag-textSecondary hover:bg-ag-sidebar cursor-pointer"
            >
              {t('automations.actions.cancel')}
            </button>
            <button
              type="submit"
              data-testid="automation-save-btn"
              disabled={isSubmitting}
              className="rounded-lg bg-ag-primary px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {editingItem
                ? t('automations.actions.saveChanges')
                : t('automations.actions.savePaused')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
