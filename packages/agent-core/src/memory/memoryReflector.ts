import type {
  HarnessExperienceCategory,
  MemoryCategory,
  MemoryConsolidationDecision,
  MemoryItem,
  MemoryLearningMode,
  MemoryReflectionSummary,
  MemoryScope,
  MemorySource,
} from '@harni/types';
import { ExperienceManager } from '../harness/experienceManager.js';
import { redactSecrets } from '../utils/secretGuard.js';
import type { MemoryService } from './memoryService.js';

export type ReflectionLlmCaller = (prompt: string, systemPrompt: string) => Promise<string>;

export interface ReflectionApprovalRejection {
  toolName: string;
  argumentsSummary: string;
  feedback: string;
}

export interface ReflectionQuestionDecision {
  question: string;
  answers: string[];
  customInput?: string;
}

export interface ReflectionCandidate {
  scope: MemoryScope;
  category: MemoryCategory;
  title: string;
  content: string;
  triggerCondition?: string;
  tags: string[];
  relatedFiles: string[];
  confidence: number;
}

export interface ReflectionInput {
  workspaceRoot: string;
  sessionId?: string;
  gitCommit?: string;
  taskDescription: string;
  modifiedFiles: string[];
  gitDiffStat?: string;
  gitDiffExcerpt?: string;
  successfulActions: string[];
  encounteredErrors: string[];
  autoTestRetries?: number;
  approvalRejections: ReflectionApprovalRejection[];
  questionDecisions: ReflectionQuestionDecision[];
  conversationExcerpt?: string;
  defaultSource?: MemorySource;
}

export interface ReflectionRunResult {
  summary: MemoryReflectionSummary;
  learnedMemories: MemoryItem[];
}

const VALID_CATEGORIES = new Set<MemoryCategory>([
  'preference',
  'fact',
  'procedural',
  'pitfall',
  'decision',
]);

const VALID_DECISIONS = new Set<MemoryConsolidationDecision>([
  'ADD',
  'UPDATE',
  'MERGE',
  'SUPERSEDE',
  'NOOP',
]);

function mapHarnessToMemoryCategory(category: HarnessExperienceCategory): MemoryCategory {
  switch (category) {
    case 'pitfall':
      return 'pitfall';
    case 'architectural':
      return 'fact';
    case 'bug_fix':
    case 'workflow':
    case 'tool_usage':
    default:
      return 'procedural';
  }
}

function emptySummary(
  mode: MemoryLearningMode,
  usedFallback = false,
): MemoryReflectionSummary {
  return {
    mode,
    extractedCount: 0,
    addedCount: 0,
    updatedCount: 0,
    mergedCount: 0,
    supersededCount: 0,
    noopCount: 0,
    usedFallback,
  };
}

/**
 * Extracts and parses the outermost balanced JSON object from an LLM response,
 * stripping optional markdown code fences.
 */
export function parseJsonObjectFromLlm(raw: string): Record<string, unknown> | null {
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  if (!text) return null;

  // Strip markdown code fences if present (linear indexOf scan, no regex backtracking)
  const fenceStart = text.indexOf('```');
  if (fenceStart !== -1) {
    let bodyStart = fenceStart + 3;
    const maybeLang = text.slice(bodyStart, bodyStart + 4);
    if (maybeLang === 'json' || maybeLang === 'JSON') {
      bodyStart += 4;
    }
    const fenceEnd = text.indexOf('```', bodyStart);
    if (fenceEnd !== -1) {
      const inner = text.slice(bodyStart, fenceEnd).trim();
      if (inner) {
        text = inner;
      }
    }
  }

  // Find outermost balanced { ... } object respecting string literals
  const startIdx = text.indexOf('{');
  if (startIdx === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  let endIdx = -1;

  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        endIdx = i;
        break;
      }
    }
  }

  if (endIdx === -1) return null;
  const candidateJson = text.slice(startIdx, endIdx + 1);

  try {
    const parsed: unknown = JSON.parse(candidateJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Normalizes raw candidate objects returned by an LLM into bounded `ReflectionCandidate[]`.
 */
export function normalizeReflectionCandidates(
  rawCandidates: unknown[],
  maxCount = 3,
): ReflectionCandidate[] {
  const normalized: ReflectionCandidate[] = [];

  for (const raw of rawCandidates) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const obj = raw as Record<string, unknown>;

    const title = typeof obj.title === 'string' ? obj.title.trim() : '';
    const content = typeof obj.content === 'string' ? obj.content.trim() : '';
    if (!title || !content) continue;

    const rawScope = typeof obj.scope === 'string' ? obj.scope.trim().toLowerCase() : 'workspace';
    const scope: MemoryScope = rawScope === 'global' ? 'global' : 'workspace';

    const rawCat = typeof obj.category === 'string' ? obj.category.trim().toLowerCase() : 'fact';
    const category: MemoryCategory = VALID_CATEGORIES.has(rawCat as MemoryCategory)
      ? (rawCat as MemoryCategory)
      : 'fact';

    const triggerCondition =
      typeof obj.triggerCondition === 'string' && obj.triggerCondition.trim()
        ? obj.triggerCondition.trim()
        : undefined;

    const tags = Array.isArray(obj.tags)
      ? obj.tags
          .filter((t): t is string => typeof t === 'string')
          .map((t) => t.trim())
          .filter(Boolean)
      : [];

    const relatedFiles = Array.isArray(obj.relatedFiles)
      ? obj.relatedFiles
          .filter((f): f is string => typeof f === 'string')
          .map((f) => f.trim())
          .filter(Boolean)
      : [];

    const rawConf = typeof obj.confidence === 'number' && Number.isFinite(obj.confidence)
      ? obj.confidence
      : 0.85;
    const confidence = Math.min(1, Math.max(0, rawConf));

    normalized.push({
      scope,
      category,
      title,
      content,
      ...(triggerCondition ? { triggerCondition } : {}),
      tags,
      relatedFiles,
      confidence,
    });

    if (normalized.length >= maxCount) break;
  }

  return normalized;
}

/**
 * Two-stage LLM-powered memory reflection & consolidation engine with rule-based fallback.
 */
export class MemoryReflector {
  constructor(private readonly memoryService: MemoryService) {}

  public hasHighSignal(input: ReflectionInput): boolean {
    return (
      input.modifiedFiles.length > 0 ||
      Boolean(input.gitDiffStat?.trim()) ||
      input.encounteredErrors.length > 0 ||
      (input.autoTestRetries ?? 0) > 0 ||
      input.approvalRejections.length > 0 ||
      input.questionDecisions.length > 0
    );
  }

  public async reflectAndConsolidate(
    input: ReflectionInput,
    options: { mode: MemoryLearningMode; llmCaller?: ReflectionLlmCaller },
  ): Promise<ReflectionRunResult> {
    if (options.mode === 'manual' || !this.hasHighSignal(input)) {
      return {
        summary: emptySummary(options.mode, false),
        learnedMemories: [],
      };
    }

    const hasCodeOrErrorSignal =
      input.modifiedFiles.length > 0 ||
      Boolean(input.gitDiffStat?.trim()) ||
      input.encounteredErrors.length > 0 ||
      (input.autoTestRetries ?? 0) > 0;
    const hasFeedbackSignal =
      input.approvalRejections.length > 0 || input.questionDecisions.length > 0;
    const hasFeedbackOnly = !hasCodeOrErrorSignal && hasFeedbackSignal;

    if (options.mode === 'auto' && options.llmCaller) {
      const extractSystemPrompt = [
        'You are a long-term memory extraction assistant for a coding agent.',
        'Extract only durable, reusable, high-signal lessons, user preferences, architectural facts, pitfalls, or decisions.',
        'Skip trivial tool execution logs, one-off file listings, and transient details.',
        'NEVER include secrets, API keys, passwords, bearer tokens, or private keys.',
        'Classify user-wide coding habits/style/preferences as scope "global" with category "preference".',
        'Classify repository facts, pitfalls, decisions, and workflows as scope "workspace".',
        'Return strictly valid JSON: { "candidates": [ ... ] } with at most 3 items.',
        'Each candidate object must have: scope ("global" | "workspace"), category ("preference" | "fact" | "procedural" | "pitfall" | "decision"), title, content, triggerCondition (optional), tags (string[]), relatedFiles (string[]), confidence (0..1).',
        'If there is nothing worth remembering long-term, return { "candidates": [] }.',
      ].join('\n');

      const extractPrompt = this.buildExtractPrompt(input);

      let parsed: Record<string, unknown> | null = null;
      try {
        const raw = await options.llmCaller(extractPrompt, extractSystemPrompt);
        parsed = parseJsonObjectFromLlm(raw);
      } catch {
        return this.runRuleBasedFallback(input, options.mode, true);
      }

      if (!parsed || !Array.isArray(parsed.candidates)) {
        return this.runRuleBasedFallback(input, options.mode, true);
      }

      const candidates = normalizeReflectionCandidates(parsed.candidates, 3);
      if (candidates.length === 0) {
        return {
          summary: emptySummary(options.mode, false),
          learnedMemories: [],
        };
      }

      const defaultSource: MemorySource =
        input.defaultSource ?? (hasFeedbackOnly ? 'user_feedback' : 'reflection');

      const consolidated = await this.consolidateCandidates(
        candidates,
        {
          workspaceRoot: input.workspaceRoot,
          sessionId: input.sessionId,
          gitCommit: input.gitCommit,
          defaultSource,
          hasFeedbackOnly,
        },
        options.llmCaller,
      );

      return {
        summary: {
          ...consolidated.summary,
          mode: options.mode,
        },
        learnedMemories: consolidated.learnedMemories,
      };
    }

    const usedFallback = options.mode === 'auto' && !options.llmCaller;
    return this.runRuleBasedFallback(input, options.mode, usedFallback);
  }

  public async consolidateCandidates(
    candidates: ReflectionCandidate[],
    input: {
      workspaceRoot: string;
      sessionId?: string;
      gitCommit?: string;
      defaultSource: MemorySource;
      hasFeedbackOnly?: boolean;
    },
    llmCaller?: ReflectionLlmCaller,
  ): Promise<ReflectionRunResult> {
    const summary: MemoryReflectionSummary = {
      mode: 'auto',
      extractedCount: candidates.length,
      addedCount: 0,
      updatedCount: 0,
      mergedCount: 0,
      supersededCount: 0,
      noopCount: 0,
      usedFallback: false,
    };
    const learnedMemories: MemoryItem[] = [];

    const compareSystemPrompt = [
      'You are a long-term memory consolidation assistant.',
      'Compare the new candidate memory against existing similar memories and choose exactly one decision:',
      '- "NOOP": The candidate is already covered by existing memories; do nothing.',
      '- "ADD": The candidate captures distinct new knowledge; add as a new memory.',
      '- "UPDATE": Update an existing memory (targetId) with refined details.',
      '- "MERGE": Combine the candidate with an existing memory (targetId) into unified mergedTitle/mergedContent/mergedTags/mergedRelatedFiles.',
      '- "SUPERSEDE": The candidate directly contradicts or replaces an outdated existing memory (targetId).',
      'Return strictly valid JSON: { "decision": "ADD" | "UPDATE" | "MERGE" | "SUPERSEDE" | "NOOP", "targetId"?: string, "mergedTitle"?: string, "mergedContent"?: string, "mergedTags"?: string[], "mergedRelatedFiles"?: string[] }.',
    ].join('\n');

    for (const candidate of candidates) {
      const candidateScope = candidate.scope;
      const candidateWorkspaceRoot =
        candidateScope === 'workspace' ? input.workspaceRoot : undefined;
      const candidateSource = input.defaultSource;
      const gitCommitOpt =
        candidateScope === 'workspace' && input.gitCommit
          ? { gitCommit: input.gitCommit }
          : {};

      const existingRes = await this.memoryService.searchMemoriesHybrid({
        query: `${candidate.title} ${candidate.content.slice(0, 200)}`,
        scope: candidateScope,
        workspaceRoot: candidateWorkspaceRoot,
        limit: 5,
        recordAccess: false,
      });
      const existing = existingRes.memories;

      if (existing.length === 0) {
        const saved = this.memoryService.saveMemory({
          scope: candidateScope,
          workspaceRoot: candidateWorkspaceRoot,
          category: candidate.category,
          title: candidate.title,
          content: candidate.content,
          triggerCondition: candidate.triggerCondition,
          tags: candidate.tags,
          relatedFiles: candidate.relatedFiles,
          confidence: candidate.confidence,
          source: candidateSource,
          sourceSessionId: input.sessionId,
          ...gitCommitOpt,
        });
        summary.addedCount++;
        learnedMemories.push(saved);
        continue;
      }

      if (!llmCaller) {
        const res = this.memoryService.saveMemoryWithOutcome({
          scope: candidateScope,
          workspaceRoot: candidateWorkspaceRoot,
          category: candidate.category,
          title: candidate.title,
          content: candidate.content,
          triggerCondition: candidate.triggerCondition,
          tags: candidate.tags,
          relatedFiles: candidate.relatedFiles,
          confidence: candidate.confidence,
          source: candidateSource,
          sourceSessionId: input.sessionId,
          ...gitCommitOpt,
        });
        if (res.outcome === 'created') {
          summary.addedCount++;
        } else {
          summary.updatedCount++;
        }
        learnedMemories.push(res.memory);
        continue;
      }

      const comparePrompt = this.buildComparePrompt(candidate, existing);
      let parsed: Record<string, unknown> | null = null;

      try {
        const raw = await llmCaller(comparePrompt, compareSystemPrompt);
        parsed = parseJsonObjectFromLlm(raw);
      } catch {
        parsed = null;
      }

      const rawDecision =
        typeof parsed?.decision === 'string'
          ? parsed.decision.trim().toUpperCase()
          : '';
      const decision = VALID_DECISIONS.has(rawDecision as MemoryConsolidationDecision)
        ? (rawDecision as MemoryConsolidationDecision)
        : null;

      if (!parsed || !decision) {
        summary.usedFallback = true;
        const res = this.memoryService.saveMemoryWithOutcome({
          scope: candidateScope,
          workspaceRoot: candidateWorkspaceRoot,
          category: candidate.category,
          title: candidate.title,
          content: candidate.content,
          triggerCondition: candidate.triggerCondition,
          tags: candidate.tags,
          relatedFiles: candidate.relatedFiles,
          confidence: candidate.confidence,
          source: candidateSource,
          sourceSessionId: input.sessionId,
          ...gitCommitOpt,
        });
        if (res.outcome === 'created') {
          summary.addedCount++;
        } else {
          summary.updatedCount++;
        }
        learnedMemories.push(res.memory);
        continue;
      }

      if (decision === 'NOOP') {
        summary.noopCount++;
        continue;
      }

      const targetId = typeof parsed.targetId === 'string' ? parsed.targetId.trim() : '';
      const target = targetId ? existing.find((m) => m.id === targetId) : undefined;

      if (decision === 'ADD' || !target) {
        const saved = this.memoryService.saveMemory({
          scope: candidateScope,
          workspaceRoot: candidateWorkspaceRoot,
          category: candidate.category,
          title: candidate.title,
          content: candidate.content,
          triggerCondition: candidate.triggerCondition,
          tags: candidate.tags,
          relatedFiles: candidate.relatedFiles,
          confidence: candidate.confidence,
          source: candidateSource,
          sourceSessionId: input.sessionId,
          ...gitCommitOpt,
        });
        summary.addedCount++;
        learnedMemories.push(saved);
        continue;
      }

      if (decision === 'UPDATE' || decision === 'MERGE') {
        const mergedTitle =
          typeof parsed.mergedTitle === 'string' && parsed.mergedTitle.trim()
            ? parsed.mergedTitle.trim()
            : candidate.title;
        const mergedContent =
          typeof parsed.mergedContent === 'string' && parsed.mergedContent.trim()
            ? parsed.mergedContent.trim()
            : candidate.content;
        const parsedTags = Array.isArray(parsed.mergedTags)
          ? parsed.mergedTags
              .filter((t): t is string => typeof t === 'string')
              .map((t) => t.trim())
              .filter(Boolean)
          : [];
        const fallbackTags = Array.from(new Set([...target.tags, ...candidate.tags]));
        const mergedTags =
          parsedTags.length > 0
            ? Array.from(new Set([...target.tags, ...parsedTags]))
            : fallbackTags;

        const parsedRelatedFiles = Array.isArray(parsed.mergedRelatedFiles)
          ? parsed.mergedRelatedFiles
              .filter((f): f is string => typeof f === 'string')
              .map((f) => f.trim())
              .filter(Boolean)
          : [];
        const fallbackRelatedFiles = Array.from(
          new Set([...target.relatedFiles, ...candidate.relatedFiles]),
        );
        const mergedRelatedFiles =
          parsedRelatedFiles.length > 0
            ? Array.from(new Set([...target.relatedFiles, ...parsedRelatedFiles]))
            : fallbackRelatedFiles;

        if (target.pinned) {
          // CRITICAL PINNED GUARDRAIL: never overwrite a pinned memory on UPDATE/MERGE
          const saved = this.memoryService.saveMemory(
            {
              scope: candidateScope,
              workspaceRoot: candidateWorkspaceRoot,
              category: candidate.category,
              title: mergedTitle,
              content: mergedContent,
              triggerCondition: candidate.triggerCondition,
              tags: mergedTags,
              relatedFiles: mergedRelatedFiles,
              confidence: candidate.confidence,
              source: candidateSource,
              sourceSessionId: input.sessionId,
              ...gitCommitOpt,
            },
            { skipTitleDedup: true },
          );
          summary.addedCount++;
          learnedMemories.push(saved);
          continue;
        }

        const updated = this.memoryService.updateMemory(target.id, {
          title: mergedTitle,
          content: mergedContent,
          triggerCondition: candidate.triggerCondition,
          tags: mergedTags,
          relatedFiles: mergedRelatedFiles,
          confidence: Math.max(target.confidence, candidate.confidence),
          ...gitCommitOpt,
        });
        if (updated) {
          learnedMemories.push(updated);
        }
        if (decision === 'UPDATE') {
          summary.updatedCount++;
        } else {
          summary.mergedCount++;
        }
        continue;
      }

      // decision === 'SUPERSEDE'
      if (target.pinned) {
        // CRITICAL PINNED GUARDRAIL: never overwrite or delete a pinned memory
        const saved = this.memoryService.saveMemory(
          {
            scope: candidateScope,
            workspaceRoot: candidateWorkspaceRoot,
            category: candidate.category,
            title: candidate.title,
            content: candidate.content,
            triggerCondition: candidate.triggerCondition,
            tags: candidate.tags,
            relatedFiles: candidate.relatedFiles,
            confidence: candidate.confidence,
            source: candidateSource,
            sourceSessionId: input.sessionId,
            ...gitCommitOpt,
          },
          { skipTitleDedup: true },
        );
        summary.addedCount++;
        learnedMemories.push(saved);
      } else {
        const updated = this.memoryService.updateMemory(target.id, {
          category: candidate.category,
          title: candidate.title,
          content: candidate.content,
          triggerCondition: candidate.triggerCondition ?? null,
          tags: candidate.tags,
          relatedFiles: candidate.relatedFiles,
          confidence: candidate.confidence,
          ...gitCommitOpt,
        });
        if (updated) {
          learnedMemories.push(updated);
        }
        summary.supersededCount++;
      }
    }

    return { summary, learnedMemories };
  }

  private runRuleBasedFallback(
    input: ReflectionInput,
    mode: MemoryLearningMode,
    usedFallback: boolean,
  ): ReflectionRunResult {
    const summary = emptySummary(mode, usedFallback);
    const learnedMemories: MemoryItem[] = [];

    const recordOutcome = (res: { memory: MemoryItem; outcome: 'created' | 'updated' }) => {
      summary.extractedCount++;
      if (res.outcome === 'created') {
        summary.addedCount++;
      } else {
        summary.updatedCount++;
      }
      learnedMemories.push(res.memory);
    };

    const gitCommitOpt = input.gitCommit ? { gitCommit: input.gitCommit } : {};

    for (const rejection of input.approvalRejections) {
      const feedback = rejection.feedback?.trim();
      if (!feedback) continue;
      const res = this.memoryService.saveMemoryWithOutcome({
        scope: 'workspace',
        workspaceRoot: input.workspaceRoot,
        category: 'pitfall',
        title: `Avoid ${rejection.toolName}: ${feedback.slice(0, 70)}`,
        content: `User rejected tool "${rejection.toolName}" (${rejection.argumentsSummary || 'no args'}).\nFeedback: ${feedback}`,
        triggerCondition: `When preparing to call ${rejection.toolName}`,
        tags: ['user_feedback', 'approval_rejection', rejection.toolName],
        relatedFiles: input.modifiedFiles.slice(0, 10),
        confidence: 0.9,
        source: 'user_feedback',
        sourceSessionId: input.sessionId,
        ...gitCommitOpt,
      });
      recordOutcome(res);
    }

    for (const q of input.questionDecisions) {
      const cleanAnswers = q.answers.map((a) => a.trim()).filter(Boolean);
      const custom = q.customInput?.trim() ?? '';
      if (cleanAnswers.length === 0 && !custom) continue;

      const decisionText = [...cleanAnswers, ...(custom ? [custom] : [])].join('; ');
      const res = this.memoryService.saveMemoryWithOutcome({
        scope: 'workspace',
        workspaceRoot: input.workspaceRoot,
        category: 'decision',
        title: `Decision: ${q.question.trim().slice(0, 80)}`,
        content: `Question: ${q.question.trim()}\nChosen answer: ${decisionText}`,
        tags: ['user_feedback', 'decision'],
        relatedFiles: input.modifiedFiles.slice(0, 10),
        confidence: 0.9,
        source: 'user_feedback',
        sourceSessionId: input.sessionId,
        ...gitCommitOpt,
      });
      recordOutcome(res);
    }

    if (
      (input.modifiedFiles.length > 0 || input.encounteredErrors.length > 0) &&
      input.taskDescription.trim()
    ) {
      const synthesized = ExperienceManager.synthesizeFromResolution({
        taskDescription: input.taskDescription,
        successfulActions: [...input.successfulActions],
        encounteredErrors: [...input.encounteredErrors],
        keyFiles: [...input.modifiedFiles],
      });
      const content = [synthesized.summary, synthesized.actionableGuidance]
        .filter(Boolean)
        .join('\n');

      const res = this.memoryService.saveMemoryWithOutcome({
        scope: 'workspace',
        workspaceRoot: input.workspaceRoot,
        category: mapHarnessToMemoryCategory(synthesized.category),
        title: synthesized.title,
        content,
        triggerCondition: synthesized.triggerCondition,
        tags: synthesized.tags,
        relatedFiles: synthesized.relatedFiles,
        confidence: synthesized.confidenceScore ?? 0.9,
        source: 'auto_experience',
        sourceSessionId: input.sessionId,
        ...gitCommitOpt,
      });
      recordOutcome(res);
    }

    return { summary, learnedMemories };
  }

  private buildExtractPrompt(input: ReflectionInput): string {
    const safe = (text: string, maxLen: number): string =>
      redactSecrets(text).text.slice(0, maxLen);

    const parts: string[] = [
      `Task Description:\n${safe(input.taskDescription, 1500)}`,
    ];

    if (input.modifiedFiles.length > 0) {
      parts.push(`Modified Files:\n${input.modifiedFiles.slice(0, 30).join('\n')}`);
    }
    if (input.gitDiffStat?.trim()) {
      parts.push(`Git Diff Stat:\n${safe(input.gitDiffStat, 1500)}`);
    }
    if (input.gitDiffExcerpt?.trim()) {
      parts.push(`Git Diff Excerpt:\n${safe(input.gitDiffExcerpt, 4000)}`);
    }
    if (input.successfulActions.length > 0) {
      parts.push(
        `Successful Actions:\n${input.successfulActions
          .slice(0, 15)
          .map((a) => redactSecrets(a).text)
          .join('\n')}`,
      );
    }
    if (input.encounteredErrors.length > 0) {
      parts.push(
        `Encountered Errors:\n${input.encounteredErrors
          .slice(0, 10)
          .map((e) => redactSecrets(e).text)
          .join('\n')}`,
      );
    }
    if ((input.autoTestRetries ?? 0) > 0) {
      parts.push(`Auto-Test Retries: ${input.autoTestRetries}`);
    }
    if (input.approvalRejections.length > 0) {
      const lines = input.approvalRejections.map(
        (r) =>
          `- Tool: ${r.toolName} (${redactSecrets(r.argumentsSummary).text}) -> Feedback: ${redactSecrets(r.feedback).text}`,
      );
      parts.push(`User Approval Rejections:\n${lines.join('\n')}`);
    }
    if (input.questionDecisions.length > 0) {
      const lines = input.questionDecisions.map((q) => {
        const ans = [...q.answers, ...(q.customInput ? [q.customInput] : [])]
          .map((item) => redactSecrets(item).text)
          .join('; ');
        return `- Q: ${redactSecrets(q.question).text} -> A: ${ans}`;
      });
      parts.push(`User Question Decisions:\n${lines.join('\n')}`);
    }
    if (input.conversationExcerpt?.trim()) {
      parts.push(`Conversation Excerpt:\n${safe(input.conversationExcerpt, 3000)}`);
    }

    return redactSecrets(parts.join('\n\n')).text;
  }

  private buildComparePrompt(
    candidate: ReflectionCandidate,
    existing: MemoryItem[],
  ): string {
    const existingPayload = existing.map((m) => ({
      id: m.id,
      title: m.title,
      content: m.content,
      category: m.category,
      pinned: m.pinned,
      tags: m.tags,
      relatedFiles: m.relatedFiles,
    }));

    return [
      'Candidate Memory:',
      JSON.stringify(candidate, null, 2),
      '',
      'Existing Similar Memories:',
      JSON.stringify(existingPayload, null, 2),
    ].join('\n');
  }
}
