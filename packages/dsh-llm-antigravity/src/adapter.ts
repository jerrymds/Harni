import { execFile, type spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { AgyBinaryResolver } from './agyBinaryResolver.js';
import {
  AGY_ACP_SESSION_POOL,
  AcpAuthError,
  AcpTimeoutError,
  AgyAcpSessionPool,
  isAuthErrorText,
} from './agyAcpSession.js';
import {
  DshLlmError,
  LlmAdapterBase,
  ReasoningEffortId,
  ToolCallId,
  type GenerateOptions,
  type LlmDiscoveredModel,
  type LlmModelDiscoveryRequest,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmReasoningEffortInfo,
  type LlmResolvedModelInfo,
  type PreparedAdapterCall,
  type ResolvedRetryPolicy,
  type StreamChunk,
  type TokenUsage,
} from './dshTypes.js';
import {
  ToolCallStreamFilter,
  buildAgyCompositePrompt,
  buildAgyPromptParts,
  buildAgySessionKey,
  convertDshMessages,
  extractTextToolCalls,
} from './promptBuilder.js';

const execFileAsync = promisify(execFile);

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: { timeout?: number; windowsHide?: boolean },
) => Promise<{ stdout: string; stderr: string }>;

export const DEFAULT_AGY_STARTUP_TIMEOUT_MS = 30_000;
export const DEFAULT_AGY_IDLE_TIMEOUT_MS = 300_000;
export const DEFAULT_AGY_CONTEXT_WINDOW = 1_048_576;
export const DEFAULT_AGY_MAX_TOKENS = 8_192;
const AGY_MODELS_CACHE_TTL_MS = 5 * 60_000;

export interface AntigravityCatalogModel {
  id: string;
  name?: string;
  description?: string;
  contextWindow?: number;
  maxTokens?: number;
}

export const ANTIGRAVITY_DEFAULT_MODELS: readonly AntigravityCatalogModel[] = [
  {
    id: 'gemini-3.8-flash',
    name: 'Gemini 3.8 Flash',
    description: 'Google Antigravity - Fast agent & coding model (recommended default)',
    contextWindow: 1_048_576,
    maxTokens: 8_192,
  },
  {
    id: 'gemini-3.8-pro',
    name: 'Gemini 3.8 Pro',
    description: 'Google Antigravity - Flagship complex architecture & multi-step reasoning',
    contextWindow: 2_097_152,
    maxTokens: 8_192,
  },
  {
    id: 'claude-sonnet-5-5:acp',
    name: 'Claude 3.5 Sonnet (ACP)',
    description: 'Anthropic Claude Sonnet routed via Antigravity ACP',
    contextWindow: 200_000,
    maxTokens: 8_192,
  },
  {
    id: 'claude-opus-5-5:acp',
    name: 'Claude 3.5 Opus (ACP)',
    description: 'Anthropic Claude Opus routed via Antigravity ACP',
    contextWindow: 200_000,
    maxTokens: 8_192,
  },
  {
    id: 'gpt-oss-120b-medium:acp',
    name: 'GPT-OSS 120B (ACP)',
    description: 'Open-weight 120B reasoning model routed via Antigravity ACP',
    contextWindow: 131_072,
    maxTokens: 8_192,
  },
];

export type AntigravityReasoningEffort = 'off' | 'low' | 'medium' | 'high';

const SUPPORTED_EFFORT_SET = new Set<string>(['off', 'low', 'medium', 'high']);

const SELECTABLE_REASONING_EFFORTS: readonly LlmReasoningEffortInfo[] = [
  { id: ReasoningEffortId('off'), name: 'Off' },
  { id: ReasoningEffortId('low'), name: 'Low' },
  { id: ReasoningEffortId('medium'), name: 'Medium' },
  { id: ReasoningEffortId('high'), name: 'High' },
];

export interface AntigravityConnectionOptions {
  providerName: string;
  agyPath?: string;
  geminiDir?: string;
  mode: 'direct' | 'acp';
  dangerouslySkipPermissions: boolean;
  defaultReasoningEffort: AntigravityReasoningEffort;
  maxTokens: number;
  defaultContextWindow: number;
  models: readonly AntigravityCatalogModel[];
  startupTimeoutMs: number;
  streamIdleTimeoutMs: number;
  workspaceDir?: string;
  addDirs?: readonly string[];
  agent?: string;
  retryPolicy?: ResolvedRetryPolicy;
}

export interface AntigravityAdapterOptions {
  options: () => AntigravityConnectionOptions;
  sessionPool?: AgyAcpSessionPool;
  spawnFn?: typeof spawn;
  execFileFn?: ExecFileFn;
}

/**
 * Checks whether an Antigravity model ID has a fixed thinking depth and therefore
 * does not accept selectable reasoning effort suffixes.
 */
export function isFixedDepthAntigravityModel(model?: string): boolean {
  const trimmed = (model || '').trim();
  if (!trimmed) return false;
  const base = trimmed.toLowerCase().endsWith(':acp') ? trimmed.slice(0, -4) : trimmed;
  return (
    base.toLowerCase() === 'gpt-oss-120b-medium' ||
    /^gemini-pro-orchestrator-/i.test(base) ||
    /-(low|medium|high|xhigh)$/i.test(base)
  );
}

/**
 * Composes an Antigravity model ID with its reasoning effort suffix (`-low`, `-medium`, `-high`)
 * while preserving `:acp` suffixes and fixed-depth model names.
 */
export function composeAntigravityModel(model?: string, effort?: string): string {
  const trimmed = (model || '').trim();
  if (!trimmed) {
    return 'gemini-3.8-flash-medium';
  }

  const hasAcp = trimmed.toLowerCase().endsWith(':acp');
  const base = hasAcp ? trimmed.slice(0, -4) : trimmed;

  if (isFixedDepthAntigravityModel(trimmed)) {
    return trimmed;
  }

  let targetDepth = 'medium';
  if (effort === 'low') {
    targetDepth = 'low';
  } else if (effort === 'high' || effort === 'ultra' || effort === 'max') {
    targetDepth = 'high';
  } else {
    targetDepth = 'medium';
  }

  const composed = `${base}-${targetDepth}`;
  return hasAcp ? `${composed}:acp` : composed;
}

/**
 * Converts a model ID (optionally ending in `:acp`) into the raw `agy acp` `modelId`.
 */
export function toAgyAcpModelId(model?: string, effort?: string): string {
  return composeAntigravityModel(model, effort).replace(/:acp$/i, '');
}

/**
 * Normalizes an Antigravity model ID by stripping thinking level suffixes (`-low`, `-medium`, `-high`, `-xhigh`).
 */
export function normalizeAntigravityModelId(rawId: string): string {
  const trimmed = (rawId || '').trim();
  const hasAcp = trimmed.toLowerCase().endsWith(':acp');
  let base = hasAcp ? trimmed.slice(0, -4) : trimmed;

  if (
    base.toLowerCase() !== 'gpt-oss-120b-medium' &&
    !/^gemini-pro-orchestrator-/i.test(base)
  ) {
    base = base.replace(/-(low|medium|high|xhigh)$/i, '');
  }

  return hasAcp ? `${base}:acp` : base;
}

/**
 * Normalizes an Antigravity display name by stripping redundant level and mode badges.
 */
export function normalizeAntigravityModelName(rawName?: string, normalizedId?: string): string {
  let name = (rawName || normalizedId || '').trim();
  name = name
    .replace(/\s*\((?:low|medium|high|xhigh)\)/gi, '')
    .replace(/\s*-\s*(?:low|medium|high|xhigh)$/gi, '')
    .replace(/\s*\(antigravity\)/gi, '')
    .replace(/\s*\(acp\s+mode\)/gi, '')
    .trim();

  const isAcp = (normalizedId || '').toLowerCase().endsWith(':acp') || /\(acp\)/i.test(rawName || '');
  name = name.replace(/\s*\(acp\)/gi, '').trim();
  return isAcp ? `${name} (ACP)` : name;
}

export function inferAgyModelContextWindow(
  modelId: string,
  defaultContextWindow = DEFAULT_AGY_CONTEXT_WINDOW,
): number {
  const lower = modelId.toLowerCase();
  if (lower.includes('gemini-4') || lower.includes('pro') || lower.includes('orchestrator')) {
    return 2_097_152;
  }
  if (lower.includes('claude')) {
    return 200_000;
  }
  if (lower.includes('gpt')) {
    return 131_072;
  }
  return defaultContextWindow;
}

/**
 * Parses `<id>\t<displayName>` lines from `agy models` CLI output.
 */
export function parseAgyModelsOutput(
  rawOutput: string,
  defaultContextWindow = DEFAULT_AGY_CONTEXT_WINDOW,
): AntigravityCatalogModel[] {
  if (!rawOutput || typeof rawOutput !== 'string') {
    return [];
  }

  const lines = rawOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const parsed: AntigravityCatalogModel[] = [];

  for (const line of lines) {
    if (/^fetching\b/i.test(line) || /^[-=]+$/.test(line)) continue;

    const parts = line.includes('\t')
      ? line.split('\t').map((p) => p.trim())
      : line.split(/\s{2,}/).map((p) => p.trim());

    if (parts.length < 2) continue;

    const rawId = parts[0] || '';
    if (!rawId || /\s/.test(rawId) || /^[-=]+$/.test(rawId)) continue;

    const rawName = parts[1] || rawId;
    if (rawId.toLowerCase() === 'id' && rawName.toLowerCase().includes('name')) {
      continue;
    }

    const lowerId = rawId.toLowerCase();
    const shouldTagAcp =
      (lowerId.startsWith('claude-') || lowerId.startsWith('gpt-oss-')) &&
      !lowerId.endsWith(':acp');
    const id = shouldTagAcp ? `${rawId}:acp` : rawId;

    parsed.push({
      id,
      name: rawName,
      contextWindow: inferAgyModelContextWindow(rawId, defaultContextWindow),
    });
  }

  return parsed;
}

/**
 * Merges live discovered `agy models` entries with configured/official models while deduplicating
 * thinking-level variants.
 */
export function mergeAntigravityCatalogModels(
  liveModels: readonly AntigravityCatalogModel[],
  baseModels: readonly AntigravityCatalogModel[] = ANTIGRAVITY_DEFAULT_MODELS,
): AntigravityCatalogModel[] {
  const result: AntigravityCatalogModel[] = [];
  const seenIds = new Set<string>();
  const baseByExactId = new Map<string, AntigravityCatalogModel>();
  const baseByStem = new Map<string, AntigravityCatalogModel>();

  for (const entry of baseModels) {
    result.push(entry);
    seenIds.add(entry.id.toLowerCase());
    baseByExactId.set(entry.id.toLowerCase(), entry);

    const stem = entry.id.replace(/:acp$/i, '').toLowerCase();
    seenIds.add(stem);
    baseByStem.set(stem, entry);
  }

  for (const live of liveModels) {
    const rawId = (live.id || live.name || '').trim();
    if (!rawId) continue;

    const normalizedId = normalizeAntigravityModelId(rawId);
    const normalizedStem = normalizedId.replace(/:acp$/i, '').toLowerCase();

    if (
      baseByExactId.has(normalizedId.toLowerCase()) ||
      baseByStem.has(normalizedStem) ||
      seenIds.has(normalizedId.toLowerCase()) ||
      seenIds.has(normalizedStem)
    ) {
      continue;
    }

    const hasAcpInRaw =
      rawId.toLowerCase().endsWith(':acp') ||
      /\(acp\s*mode\)/i.test(live.name || '') ||
      /\(acp\)/i.test(live.name || '');

    const finalId =
      hasAcpInRaw && !normalizedId.endsWith(':acp') ? `${normalizedId}:acp` : normalizedId;

    const cleanName = normalizeAntigravityModelName(live.name, finalId);

    seenIds.add(finalId.toLowerCase());
    seenIds.add(finalId.replace(/:acp$/i, '').toLowerCase());
    result.push({
      ...live,
      id: finalId,
      name: cleanName,
    });
  }

  return result;
}

interface CliModelsCache {
  models: AntigravityCatalogModel[];
  cachedAt: number;
}

/**
 * DeepSeek Harness `LlmAdapter` bridging requests directly to the local `agy acp` CLI process.
 */
export class AntigravityDshAdapter extends LlmAdapterBase {
  private readonly config: AntigravityAdapterOptions;
  private readonly sessionPool: AgyAcpSessionPool;
  private readonly spawnFn?: typeof spawn;
  private readonly execFileFn: ExecFileFn;
  private cliModelsCache: CliModelsCache | null = null;

  constructor(config: AntigravityAdapterOptions) {
    super();
    this.config = config;
    this.sessionPool = config.sessionPool ?? AGY_ACP_SESSION_POOL;
    this.spawnFn = config.spawnFn;
    this.execFileFn =
      config.execFileFn ??
      ((file, args, opts) => execFileAsync(file, [...args], opts));
  }

  public clearCliModelsCache(): void {
    this.cliModelsCache = null;
  }

  public override providerInfo(provider: string): LlmProviderInfo {
    const conn = this.config.options();
    return {
      id: provider,
      name: conn.providerName || 'Antigravity (ACP)',
    };
  }

  public override providerRetryPolicy(_provider: string): ResolvedRetryPolicy | undefined {
    return this.config.options().retryPolicy;
  }

  private async fetchCliModels(
    conn: AntigravityConnectionOptions,
    forceRefresh = false,
  ): Promise<AntigravityCatalogModel[]> {
    const now = Date.now();
    if (
      !forceRefresh &&
      this.cliModelsCache &&
      now - this.cliModelsCache.cachedAt < AGY_MODELS_CACHE_TTL_MS
    ) {
      return this.cliModelsCache.models;
    }

    try {
      const binary = await AgyBinaryResolver.resolve(conn.agyPath);
      const { stdout } = await this.execFileFn(binary, ['models'], {
        timeout: 10_000,
        windowsHide: true,
      });
      const models = parseAgyModelsOutput(stdout, conn.defaultContextWindow);
      if (models.length > 0) {
        this.cliModelsCache = { models, cachedAt: now };
      }
      return models;
    } catch {
      return [];
    }
  }

  public override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const conn = this.config.options();
    const cliModels = await this.fetchCliModels(conn);
    const merged = mergeAntigravityCatalogModels(cliModels, conn.models);

    return merged.map((entry) => ({
      provider,
      id: entry.id,
      name: entry.name ?? entry.id,
      ...(entry.description !== undefined ? { description: entry.description } : {}),
      inputModalities: ['text'],
    }));
  }

  public async discoverModels(
    request: LlmModelDiscoveryRequest,
    signal?: AbortSignal,
  ): Promise<LlmDiscoveredModel[]> {
    const effectiveSignal = signal ?? request.signal;
    if (effectiveSignal?.aborted) {
      throw new DshLlmError('Antigravity model discovery aborted', 'ABORTED');
    }

    const conn = this.config.options();
    const cliModels = await this.fetchCliModels(conn, true);

    if (effectiveSignal?.aborted) {
      throw new DshLlmError('Antigravity model discovery aborted', 'ABORTED');
    }

    const merged = mergeAntigravityCatalogModels(cliModels, conn.models);
    return merged.map((entry) => ({
      id: entry.id,
      name: entry.name ?? entry.id,
      contextWindow:
        entry.contextWindow ?? inferAgyModelContextWindow(entry.id, conn.defaultContextWindow),
      maxTokens: entry.maxTokens ?? conn.maxTokens,
      inputModalities: ['text'],
    }));
  }

  private resolveModelWithConnection(
    conn: AntigravityConnectionOptions,
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): LlmResolvedModelInfo {
    if (signal?.aborted) {
      throw new DshLlmError('Antigravity model resolution aborted', 'ABORTED');
    }

    const normalizedTarget = normalizeAntigravityModelId(model).toLowerCase();
    const configured = conn.models.find(
      (entry) =>
        entry.id.toLowerCase() === model.toLowerCase() ||
        entry.id.toLowerCase() === normalizedTarget,
    );

    const contextWindow =
      configured?.contextWindow ?? inferAgyModelContextWindow(model, conn.defaultContextWindow);
    const defaultMaxTokens = configured?.maxTokens ?? conn.maxTokens;
    const fixedDepth = isFixedDepthAntigravityModel(model);

    return {
      provider,
      id: model,
      name: configured?.name?.trim() || model,
      ...(configured?.description !== undefined ? { description: configured.description } : {}),
      inputModalities: ['text'],
      context: { contextWindow },
      defaultMaxTokens,
      ...(fixedDepth
        ? {}
        : {
            reasoning: {
              efforts: SELECTABLE_REASONING_EFFORTS,
              defaultEffort: ReasoningEffortId(conn.defaultReasoningEffort),
            },
          }),
    };
  }

  public override async resolveModel(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    const conn = this.config.options();
    return this.resolveModelWithConnection(conn, provider, model, signal);
  }

  public override async prepareCall(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<PreparedAdapterCall> {
    const conn = this.config.options();
    const resolvedModel = this.resolveModelWithConnection(conn, provider, model, signal);
    return {
      model: resolvedModel,
      stream: (options: GenerateOptions) => this.streamWithConnection(options, conn),
    };
  }

  public override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const conn = this.config.options();
    return this.streamWithConnection(options, conn);
  }

  private async *streamWithConnection(
    options: GenerateOptions,
    conn: AntigravityConnectionOptions,
  ): AsyncIterable<StreamChunk> {
    if (options.signal?.aborted) {
      throw new DshLlmError('Antigravity ACP request aborted by caller', 'ABORTED');
    }

    if (options.stop !== undefined && options.stop.length > 0) {
      throw new DshLlmError(
        'Antigravity ACP does not support custom stop sequences',
        'UNSUPPORTED_OPTION',
      );
    }

    const fixedDepth = isFixedDepthAntigravityModel(options.model);
    let effectiveEffort: string = conn.defaultReasoningEffort;

    if (options.reasoningEffort !== undefined) {
      const requestedEffort = String(options.reasoningEffort);
      if (fixedDepth) {
        throw new DshLlmError(
          `Model "${options.model}" has fixed thinking depth and does not support reasoningEffort "${requestedEffort}"`,
          'UNSUPPORTED_REASONING_EFFORT',
        );
      }
      if (!SUPPORTED_EFFORT_SET.has(requestedEffort)) {
        throw new DshLlmError(
          `Antigravity ACP does not support reasoning effort "${requestedEffort}"`,
          'UNSUPPORTED_REASONING_EFFORT',
        );
      }
      effectiveEffort = requestedEffort;
    }

    const isSessionTitle = options.purpose === 'session-title';
    if (isSessionTitle && !fixedDepth) {
      effectiveEffort = 'low';
    }

    const { systemPrompt, chatMessages } = convertDshMessages(options.messages, options.system);
    const isDirectMode = conn.mode !== 'acp';
    const toolPolicy: 'allow' | 'deny' = isDirectMode ? 'deny' : 'allow';
    const effectiveTools = isSessionTitle ? [] : options.tools ?? [];

    const { preamble, turns } = buildAgyPromptParts(
      chatMessages,
      systemPrompt,
      effectiveTools,
      toolPolicy,
    );

    if (turns.length === 0) {
      throw new DshLlmError('Antigravity ACP request requires at least one user or tool turn', 'INVALID_REQUEST');
    }

    const acpModelId = toAgyAcpModelId(options.model, effectiveEffort);
    const sessionKey = buildAgySessionKey({
      sessionId: options.sessionId,
      purpose: options.purpose,
      workspaceRoot: conn.workspaceDir,
      systemPrompt: preamble,
      messages: chatMessages,
    });

    const lastTurn = turns[turns.length - 1]!;

    try {
      const agyPath = await AgyBinaryResolver.resolve(conn.agyPath);
      const { session, isNew } = await this.sessionPool.getOrCreateSession(sessionKey, {
        agyPath,
        spawnFn: this.spawnFn,
        model: acpModelId,
        systemPrompt: preamble,
        workspaceDir: conn.workspaceDir,
        addDirs: conn.addDirs ? [...conn.addDirs] : undefined,
        agent: conn.agent,
        sessionId: options.sessionId,
        geminiDir: conn.geminiDir,
        dangerouslySkipPermissions: conn.dangerouslySkipPermissions,
        interactivePermissions: false,
        disableBuiltinTools: isDirectMode,
        startupTimeoutMs: conn.startupTimeoutMs,
        turnTimeoutMs: conn.streamIdleTimeoutMs,
      });

      const currentPrompt =
        (isNew || session.turnCount === 0) && turns.length > 1
          ? buildAgyCompositePrompt(chatMessages, lastTurn)
          : lastTurn;

      let nextBlockIndex = 0;
      let reasoningIndex: number | null = null;
      let reasoningText = '';
      let textIndex: number | null = null;
      let emittedText = '';
      let rawFullText = '';
      const openedBlocks: Array<{ index: number; kind: 'reasoning' | 'text' }> = [];
      const streamFilter = new ToolCallStreamFilter();
      let lastUsage: TokenUsage | undefined;

      for await (const event of session.sendTurn(currentPrompt, {
        model: acpModelId,
        timeoutMs: conn.streamIdleTimeoutMs,
        signal: options.signal,
      })) {
        if (event.type === 'thinking') {
          if (!event.thought) continue;
          if (reasoningIndex === null) {
            reasoningIndex = nextBlockIndex++;
            openedBlocks.push({ index: reasoningIndex, kind: 'reasoning' });
            yield { type: 'block-start', index: reasoningIndex, blockType: 'reasoning' };
          }
          reasoningText += event.thought;
          yield { type: 'reasoning-delta', index: reasoningIndex, text: event.thought };
        } else if (event.type === 'token') {
          rawFullText += event.content;
          const safeDelta = streamFilter.push(event.content);
          if (safeDelta) {
            if (textIndex === null) {
              textIndex = nextBlockIndex++;
              openedBlocks.push({ index: textIndex, kind: 'text' });
              yield { type: 'block-start', index: textIndex, blockType: 'text' };
            }
            emittedText += safeDelta;
            yield { type: 'text-delta', index: textIndex, text: safeDelta };
          }
        } else if (event.type === 'usage') {
          const promptTokens = event.usage.promptTokens ?? 0;
          const completionTokens = event.usage.completionTokens ?? 0;
          const cacheRead = event.usage.cacheReadTokens;
          const cacheWrite = event.usage.cacheWriteTokens;
          lastUsage = {
            inputTokens: Math.max(0, promptTokens - (cacheRead ?? 0)),
            outputTokens: completionTokens,
            ...(event.usage.totalTokens !== undefined ? { totalTokens: event.usage.totalTokens } : {}),
            ...(cacheRead !== undefined ? { cacheReadTokens: cacheRead } : {}),
            ...(cacheWrite !== undefined ? { cacheWriteTokens: cacheWrite } : {}),
          };
        } else if (event.type === 'result') {
          if (!rawFullText && event.text) {
            rawFullText = event.text;
            const safeDelta = streamFilter.push(event.text);
            if (safeDelta) {
              if (textIndex === null) {
                textIndex = nextBlockIndex++;
                openedBlocks.push({ index: textIndex, kind: 'text' });
                yield { type: 'block-start', index: textIndex, blockType: 'text' };
              }
              emittedText += safeDelta;
              yield { type: 'text-delta', index: textIndex, text: safeDelta };
            }
          }
        }
      }

      const extractedToolCalls = extractTextToolCalls(rawFullText);
      const tailText = streamFilter.flush();
      if (tailText && (textIndex !== null || tailText.trim().length > 0)) {
        if (textIndex === null) {
          textIndex = nextBlockIndex++;
          openedBlocks.push({ index: textIndex, kind: 'text' });
          yield { type: 'block-start', index: textIndex, blockType: 'text' };
        }
        emittedText += tailText;
        yield { type: 'text-delta', index: textIndex, text: tailText };
      }

      for (const block of openedBlocks) {
        if (block.kind === 'reasoning') {
          yield {
            type: 'block-end',
            index: block.index,
            block: { type: 'reasoning', text: reasoningText },
          };
        } else {
          yield {
            type: 'block-end',
            index: block.index,
            block: { type: 'text', text: emittedText },
          };
        }
      }

      for (const tc of extractedToolCalls) {
        const idx = nextBlockIndex++;
        const callId = ToolCallId(tc.id);
        const argsJson = JSON.stringify(tc.arguments);
        yield { type: 'block-start', index: idx, blockType: 'tool-call' };
        yield {
          type: 'tool-call-delta',
          index: idx,
          id: callId,
          name: tc.name,
          argumentsDelta: argsJson,
        };
        yield {
          type: 'block-end',
          index: idx,
          block: {
            type: 'tool-call',
            id: callId,
            name: tc.name,
            arguments: argsJson,
          },
        };
      }

      if (lastUsage) {
        yield { type: 'usage', usage: lastUsage };
      }

      const totalBlocks = openedBlocks.length + extractedToolCalls.length;
      if (totalBlocks === 0) {
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              message: 'model returned a completed response with no content',
              code: 'EMPTY_RESPONSE',
            },
          },
        };
        return;
      }

      yield {
        type: 'finish',
        reason: extractedToolCalls.length > 0 ? { kind: 'tool-calls' } : { kind: 'stop' },
      };
    } catch (err) {
      if (err instanceof DshLlmError) {
        throw err;
      }
      if ((err as Error)?.name === 'AbortError' || options.signal?.aborted) {
        await this.sessionPool.evictSession(sessionKey).catch(() => {});
        throw new DshLlmError('Antigravity ACP request aborted by caller', 'ABORTED', {
          cause: err,
        });
      }
      if (err instanceof AcpTimeoutError || (err as Error)?.name === 'TimeoutError') {
        await this.sessionPool.evictSession(sessionKey).catch(() => {});
        throw new DshLlmError(
          err instanceof Error ? err.message : 'Antigravity ACP stream timed out',
          'TIMEOUT',
          { cause: err },
        );
      }
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof AcpAuthError || isAuthErrorText(message)) {
        throw new DshLlmError(message, 'AUTH', { cause: err });
      }
      throw new DshLlmError(message, 'TRANSPORT', { cause: err });
    }
  }

  public async dispose(): Promise<void> {
    await this.sessionPool.shutdown();
  }
}
