import * as path from 'node:path';
import {
  DEFAULT_AUTOMATION_BUDGET,
  DEFAULT_AUTOMATION_JITTER_MS,
  DEFAULT_AUTOMATION_MAX_ITERATIONS,
  DEFAULT_AUTOMATION_MAX_PARALLEL_RUNS,
  DEFAULT_AUTOMATION_MAX_RUNTIME_MS,
  DEFAULT_AUTOMATION_MODEL,
  type AutomationCadence,
  type AutomationConversationMode,
  type AutomationDecisionIntent,
  type AutomationDraft,
  type AutomationDraftRequest,
  type AutomationExecutionKind,
} from '@harni/types';
import type { DecisionService } from '../decision/decisionService.js';
import {
  getNextCronRunAt,
  isValidIanaTimezone,
  parseCronExpression,
} from '../scheduler/schedulerService.js';
import { getSystemTimezone } from './sqliteAutomationStore.js';

export type AutomationPromptGenerator = (params: {
  userInput: string;
  name: string;
  cronExpression: string;
  timezone: string;
  executionKind: AutomationExecutionKind;
  workspaceRoot: string;
}) => Promise<string>;

export interface AutomationDraftServiceDeps {
  decisionService?: DecisionService;
  promptGenerator?: AutomationPromptGenerator;
}

const EXPLICIT_CRON_RE =
  /(?:^|\s)((?:\*|\d+|\*\/\d+|\d+-\d+)(?:,(?:\*|\d+|\*\/\d+|\d+-\d+))*\s+(?:\*|\d+|\*\/\d+|\d+-\d+)(?:,(?:\*|\d+|\*\/\d+|\d+-\d+))*\s+(?:\*|\d+|\*\/\d+|\d+-\d+)(?:,(?:\*|\d+|\*\/\d+|\d+-\d+))*\s+(?:\*|\d+|\*\/\d+|\d+-\d+)(?:,(?:\*|\d+|\*\/\d+|\d+-\d+))*\s+(?:\*|\d+|\*\/\d+|\d+-\d+)(?:,(?:\*|\d+|\*\/\d+|\d+-\d+))*)(?:\s|$)/;

const IANA_TIMEZONE_RE = /\b((?:UTC|GMT|[A-Z][A-Za-z_]+\/[A-Z][A-Za-z0-9_+-]+(?:\/[A-Z][A-Za-z0-9_+-]+)?))\b/;

const WEEKDAY_MAP: Record<string, number> = {
  日: 0,
  天: 0,
  sun: 0,
  sunday: 0,
  一: 1,
  mon: 1,
  monday: 1,
  二: 2,
  tue: 2,
  tuesday: 2,
  三: 3,
  wed: 3,
  wednesday: 3,
  四: 4,
  thu: 4,
  thursday: 4,
  五: 5,
  fri: 5,
  friday: 5,
  六: 6,
  sat: 6,
  saturday: 6,
};

function extractTimezone(text: string, fallback?: string): string {
  const candidates = text.matchAll(new RegExp(IANA_TIMEZONE_RE.source, 'g'));
  for (const match of candidates) {
    const candidate = match[1];
    if (candidate && isValidIanaTimezone(candidate)) {
      return candidate;
    }
  }
  if (fallback && isValidIanaTimezone(fallback)) {
    return fallback.trim();
  }
  return getSystemTimezone();
}

function extractTimeOfDay(text: string): { hour: number; minute: number } {
  const lower = text.toLowerCase();
  const colonMatch = /\b(\d{1,2}):(\d{2})\s*(am|pm)?\b/i.exec(text);
  if (colonMatch) {
    let hour = Number.parseInt(colonMatch[1]!, 10);
    const minute = Math.max(0, Math.min(59, Number.parseInt(colonMatch[2]!, 10)));
    const meridiem = colonMatch[3]?.toLowerCase();
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    return { hour: Math.max(0, Math.min(23, hour)), minute };
  }

  const zhTimeMatch = /(早上|上午|中午|下午|晚上|凌晨)?\s*(\d{1,2})\s*[點点時时]\s*(?:(\d{1,2})\s*分|半)?/.exec(text);
  if (zhTimeMatch) {
    const period = zhTimeMatch[1] ?? '';
    let hour = Number.parseInt(zhTimeMatch[2]!, 10);
    const minute = zhTimeMatch[3]
      ? Math.max(0, Math.min(59, Number.parseInt(zhTimeMatch[3], 10)))
      : zhTimeMatch[0].includes('半')
        ? 30
        : 0;
    if ((period === '下午' || period === '晚上') && hour < 12) hour += 12;
    if (period === '凌晨' && hour === 12) hour = 0;
    return { hour: Math.max(0, Math.min(23, hour)), minute };
  }

  const enHourMatch = /\bat\s+(\d{1,2})\s*(am|pm)?\b/i.exec(lower);
  if (enHourMatch) {
    let hour = Number.parseInt(enHourMatch[1]!, 10);
    const meridiem = enHourMatch[2];
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    return { hour: Math.max(0, Math.min(23, hour)), minute: 0 };
  }

  if (/晚上|evening|tonight/.test(lower)) return { hour: 20, minute: 0 };
  if (/下午|afternoon/.test(lower)) return { hour: 15, minute: 0 };
  if (/中午|noon/.test(lower)) return { hour: 12, minute: 0 };
  return { hour: 9, minute: 0 };
}

function inferCronFromText(text: string, decisionCadence?: AutomationCadence): string {
  const explicitMatch = EXPLICIT_CRON_RE.exec(text);
  if (explicitMatch?.[1]) {
    try {
      parseCronExpression(explicitMatch[1]);
      return explicitMatch[1].trim();
    } catch {
      // Fall through to heuristic parsing
    }
  }

  const lower = text.toLowerCase();
  const everyMinMatch =
    /每\s*(\d{1,2})\s*分鐘/.exec(text) || /every\s+(\d{1,2})\s*minutes?\b/i.exec(lower);
  if (everyMinMatch) {
    const mins = Math.max(1, Math.min(59, Number.parseInt(everyMinMatch[1]!, 10)));
    return `*/${mins} * * * *`;
  }

  const everyHourMatch =
    /每\s*(\d{1,2})\s*小?時/.exec(text) || /every\s+(\d{1,2})\s*hours?\b/i.exec(lower);
  if (everyHourMatch) {
    const hrs = Math.max(1, Math.min(23, Number.parseInt(everyHourMatch[1]!, 10)));
    return `0 */${hrs} * * *`;
  }

  const { hour, minute } = extractTimeOfDay(text);

  const zhWeekly = /(?:每週|每周|星期|禮拜)([一二三四五六日天])/.exec(text);
  const enWeekly = /\b(?:every\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|wed|thu|fri|sat)\b/i.exec(lower);

  if (
    decisionCadence === 'hourly' ||
    /每小時|每小时|hourly|every hour/.test(lower)
  ) {
    return `${minute} * * * *`;
  }

  if (
    decisionCadence === 'weekdays' ||
    /平日|工作日|weekday|mon(?:day)?\s*[-–to]+\s*fri(?:day)?/.test(lower)
  ) {
    return `${minute} ${hour} * * 1-5`;
  }

  if (zhWeekly && zhWeekly[1]) {
    const dow = WEEKDAY_MAP[zhWeekly[1]] ?? 1;
    return `${minute} ${hour} * * ${dow}`;
  }
  if (enWeekly && enWeekly[1]) {
    const dow = WEEKDAY_MAP[enWeekly[1].toLowerCase()] ?? 1;
    return `${minute} ${hour} * * ${dow}`;
  }

  if (decisionCadence === 'weekly' || /每週|每周|weekly/.test(lower)) {
    return `${minute} ${hour} * * 1`;
  }

  if (decisionCadence === 'monthly' || /每月|monthly/.test(lower)) {
    const domMatch = /(\d{1,2})\s*[號号日]/.exec(text);
    const dom = domMatch ? Math.max(1, Math.min(28, Number.parseInt(domMatch[1]!, 10))) : 1;
    return `${minute} ${hour} ${dom} * *`;
  }

  return `${minute} ${hour} * * *`;
}

function inferExecutionKind(text: string): AutomationExecutionKind {
  const lower = text.toLowerCase();
  if (
    /重構|修改|修復|修正|新增檔案|寫入|建立檔|自動修|自動提交|refactor|fix\b|modify|edit\b|write\b|create file|auto-commit|git commit|update code/.test(
      lower,
    )
  ) {
    return 'write';
  }
  return 'readonly';
}

function inferName(text: string): string {
  const trimmed = text.trim();
  if (/(?:檢查.*pr|pr\s*檢查|pull\s*request|每日\s*pr)/i.test(trimmed)) {
    return '每日 PR 檢查';
  }
  const stripped = trimmed
    .replace(/(?:每天|每日|平日|工作日|每週|每周|每月|每小時|every\s+\w+)/gi, '')
    .replace(/(?:早上|上午|中午|下午|晚上|凌晨)?\s*\d{1,2}\s*[:點点時时]\s*\d{0,2}\s*(?:分|半|am|pm)?/gi, '')
    .replace(/\b(?:in|at|UTC|GMT|[A-Z][A-Za-z_]+\/[A-Z][A-Za-z0-9_+-]+)\b/g, '')
    .replace(/[，,。；;：:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return 'Scheduled Automation';
  return stripped.length > 32 ? `${stripped.slice(0, 32)}…` : stripped;
}

function buildSelfContainedPromptTemplate(params: {
  userInput: string;
  name: string;
  executionKind: AutomationExecutionKind;
  workspaceRoot: string;
}): string {
  const isZh = /[\u4e00-\u9fff]/.test(params.userInput);
  if (isZh) {
    const modeNote =
      params.executionKind === 'readonly'
        ? '此為唯讀檢查任務，請勿修改工作區檔案。'
        : '此為寫入型任務，請僅在允許範圍內修改檔案，系統將於隔離 worktree 中執行並等待人工 accept。';
    return [
      `任務名稱：${params.name}`,
      `目標工作區：${params.workspaceRoot}`,
      '',
      `執行目標：`,
      params.userInput.trim(),
      '',
      `執行要求：`,
      `1. 僅使用必要的唯讀檢視或已核准的單一指令完成檢查與分析。`,
      `2. 絕對不得讀取或輸出任何敏感檔案（如 .env、私鑰、API 金鑰或環境變數）。`,
      `3. ${modeNote}`,
      `4. 輸出結構化摘要報告（包含檢查項目、發現問題、風險等級與建議後續行動）。`,
    ].join('\n');
  }

  const modeNote =
    params.executionKind === 'readonly'
      ? 'This is a read-only check; do not modify workspace files.'
      : 'This is a write task; make only scoped changes inside the isolated worktree for human review before merging.';

  return [
    `Task: ${params.name}`,
    `Workspace: ${params.workspaceRoot}`,
    '',
    `Objective:`,
    params.userInput.trim(),
    '',
    `Requirements:`,
    `1. Use only minimal, necessary tools and single approved commands.`,
    `2. Never read or output secrets (.env files, private keys, credentials, or environment tokens).`,
    `3. ${modeNote}`,
    `4. Produce a concise structured report covering checks performed, findings, risks, and recommended next steps.`,
  ].join('\n');
}

export class AutomationDraftService {
  private readonly decisionService?: DecisionService;
  private readonly promptGenerator?: AutomationPromptGenerator;

  constructor(deps: AutomationDraftServiceDeps = {}) {
    this.decisionService = deps.decisionService;
    this.promptGenerator = deps.promptGenerator;
  }

  public async draftFromNaturalLanguage(
    request: AutomationDraftRequest,
    signal?: AbortSignal,
  ): Promise<AutomationDraft> {
    const trimmedInput = request.input.trim();
    if (!trimmedInput) {
      throw new Error('input is required to draft an automation');
    }
    const workspaceRoot = path.resolve(request.workspaceRoot);
    const timezone = extractTimezone(trimmedInput, request.timezone);

    let intent: AutomationDecisionIntent | null = null;
    if (this.decisionService?.isAvailable()) {
      intent = await this.decisionService.classifyAutomationIntent(trimmedInput, signal);
    }

    const cronExpression = inferCronFromText(trimmedInput, intent?.cadence);
    const executionKind: AutomationExecutionKind = intent?.executionKind ?? inferExecutionKind(trimmedInput);
    const conversationMode: AutomationConversationMode = intent?.conversationMode ?? 'new';
    const name = inferName(trimmedInput);
    const worktreeIsolation = executionKind === 'write';
    const notes: string[] = [];

    if (intent) {
      notes.push(
        `Decision model (${intent.provider}/${intent.model}) classified cadence='${intent.cadence}', executionKind='${intent.executionKind}', confidence=${intent.confidence.toFixed(2)}.`,
      );
    } else {
      notes.push('Decision model unavailable or below confidence threshold; used deterministic schedule heuristic.');
    }

    let prompt = buildSelfContainedPromptTemplate({
      userInput: trimmedInput,
      name,
      executionKind,
      workspaceRoot,
    });
    let promptSource: 'llm' | 'template' = 'template';

    if (this.promptGenerator) {
      try {
        const generated = (
          await this.promptGenerator({
            userInput: trimmedInput,
            name,
            cronExpression,
            timezone,
            executionKind,
            workspaceRoot,
          })
        ).trim();
        if (generated.length > 0) {
          prompt = generated;
          promptSource = 'llm';
        }
      } catch {
        notes.push('Primary prompt generator failed; fell back to structured self-contained prompt template.');
      }
    }

    let nextRunPreviewAt: number | undefined;
    try {
      const parsed = parseCronExpression(cronExpression);
      nextRunPreviewAt = getNextCronRunAt(parsed, Date.now(), timezone);
    } catch {
      nextRunPreviewAt = undefined;
    }

    const model =
      request.preferredModel?.trim() ||
      intent?.model ||
      DEFAULT_AUTOMATION_MODEL;

    notes.push('Review the self-contained prompt below before saving. New automations are always created paused (enabled=false).');

    return {
      name,
      prompt,
      cronExpression,
      timezone,
      scope: request.scope ?? 'workspace',
      workspaceRoot,
      ...(request.preferredProvider ? { provider: request.preferredProvider } : {}),
      model,
      conversationMode,
      executionKind,
      worktreeIsolation,
      maxRuntimeMs: DEFAULT_AUTOMATION_MAX_RUNTIME_MS,
      budget: { ...DEFAULT_AUTOMATION_BUDGET },
      maxIterations: DEFAULT_AUTOMATION_MAX_ITERATIONS,
      jitterMs: DEFAULT_AUTOMATION_JITTER_MS,
      missedTriggerPolicy: 'skip',
      overlapPolicy: 'skip',
      maxParallelRuns: DEFAULT_AUTOMATION_MAX_PARALLEL_RUNS,
      verificationEnabled: true,
      ...(nextRunPreviewAt !== undefined ? { nextRunPreviewAt } : {}),
      parserSource: intent ? 'decision_model' : 'heuristic',
      promptSource,
      ...(intent ? { decisionConfidence: intent.confidence } : {}),
      notes,
    };
  }
}
