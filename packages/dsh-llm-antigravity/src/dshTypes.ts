/**
 * Self-contained DeepSeek Harness (`@deepseek-ai/dsh-llm` & `@deepseek-ai/cordis`)
 * contracts so the plugin builds and tests cleanly both inside Harni and when
 * installed into a DeepSeek Harness profile.
 */

export type ToolCallId = string & { readonly __dshBrand?: 'ToolCallId' };
export type ReasoningEffortId = string & { readonly __dshBrand?: 'ReasoningEffortId' };
export type ProviderRequestId = string & { readonly __dshBrand?: 'ProviderRequestId' };
export type MessageId = string & { readonly __dshBrand?: 'MessageId' };

export function ToolCallId(id: string): ToolCallId {
  return id as ToolCallId;
}

export function ReasoningEffortId(id: string): ReasoningEffortId {
  return id as ReasoningEffortId;
}

export function ProviderRequestId(id: string): ProviderRequestId {
  return id as ProviderRequestId;
}

export interface TextBlock {
  type: 'text';
  text: string;
}

export interface ReasoningBlock {
  type: 'reasoning';
  text: string;
}

export interface ImageBlock {
  type: 'image';
  attachment?: unknown;
}

export interface FileBlock {
  type: 'file';
  attachment?: unknown;
}

export interface ToolCallBlock {
  type: 'tool-call';
  id: ToolCallId;
  name: string;
  arguments: string;
}

export interface ToolResultBlock {
  type: 'tool-result';
  toolCallId: ToolCallId;
  content: readonly ContentBlock[];
  isError?: boolean;
}

export type ContentBlock =
  | TextBlock
  | ReasoningBlock
  | ImageBlock
  | FileBlock
  | ToolCallBlock
  | ToolResultBlock;

export type ContentBlockType = ContentBlock['type'];

export interface SystemMessage {
  readonly id?: MessageId | string;
  readonly role: 'system';
  readonly content: readonly ContentBlock[];
  readonly source?: unknown;
}

export interface DeveloperMessage {
  readonly id?: MessageId | string;
  readonly role: 'developer';
  readonly content: readonly ContentBlock[];
  readonly source?: unknown;
}

export interface UserMessage {
  readonly id?: MessageId | string;
  readonly role: 'user';
  readonly content: readonly ContentBlock[];
  readonly source?: unknown;
}

export interface AssistantMessage {
  readonly id?: MessageId | string;
  readonly role: 'assistant';
  readonly content: readonly ContentBlock[];
  readonly source?: unknown;
}

export interface ToolResultMessage {
  readonly id?: MessageId | string;
  readonly role: 'tool';
  readonly toolCallId: ToolCallId;
  readonly content: readonly ContentBlock[];
  readonly isError?: boolean;
  readonly source?: unknown;
}

export type Message =
  | SystemMessage
  | DeveloperMessage
  | UserMessage
  | AssistantMessage
  | ToolResultMessage;

export interface RequestUserInput {
  readonly role: 'user';
  readonly content: readonly ContentBlock[];
  readonly id?: never;
  readonly source?: never;
}

export type RequestMessage = Message | RequestUserInput;

export interface LlmFailure {
  readonly message: string;
  readonly code: string;
  readonly status?: number;
  readonly providerRetryAfterMs?: number;
  readonly requestId?: ProviderRequestId;
  readonly offloadImages?: number;
}

export type FinishReason =
  | { kind: 'stop' }
  | { kind: 'tool-calls' }
  | { kind: 'max-tokens' }
  | { kind: 'aborted'; failure: LlmFailure }
  | { kind: 'error'; failure: LlmFailure };

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
}

export interface ReplayEnvelope {
  response: unknown;
  blocks?: readonly unknown[];
}

export type StreamChunk =
  | { type: 'block-start'; index: number; blockType: ContentBlockType }
  | { type: 'text-delta'; index: number; text: string }
  | { type: 'reasoning-delta'; index: number; text: string }
  | {
      type: 'tool-call-delta';
      index: number;
      id: ToolCallId;
      name?: string;
      argumentsDelta: string;
    }
  | { type: 'block-end'; index: number; block: ContentBlock }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'finish'; reason: FinishReason; replayState?: ReplayEnvelope };

export interface ToolSchema {
  deferLoading?: true;
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface GenerateOptions {
  provider: string;
  model: string;
  reasoningEffort?: ReasoningEffortId;
  messages: readonly RequestMessage[];
  system?: string;
  tools?: readonly ToolSchema[];
  temperature?: number;
  maxTokens?: number;
  stop?: readonly string[];
  signal?: AbortSignal;
  sessionId?: string;
  purpose?: 'compaction' | 'session-title' | (string & {});
}

export type ModelModality = 'text' | 'image';

export interface LlmProviderInfo {
  id: string;
  name: string;
}

export interface LlmModelInfo {
  provider: string;
  id: string;
  name: string;
  description?: string;
  inputModalities?: readonly ModelModality[];
}

export interface LlmModelContext {
  contextWindow: number;
}

export interface LlmReasoningEffortInfo {
  id: ReasoningEffortId;
  name: string;
  description?: string;
}

export interface LlmModelReasoningInfo {
  efforts: readonly LlmReasoningEffortInfo[];
  defaultEffort?: ReasoningEffortId;
}

export interface LlmResolvedModelInfo extends LlmModelInfo {
  context?: LlmModelContext;
  defaultMaxTokens?: number;
  reasoning?: LlmModelReasoningInfo;
}

export interface LlmNativeAuth {
  env: readonly string[];
  oauth: boolean;
}

export interface LlmConfigurableProvider {
  provider: string;
  displayName: string;
  settingsNs: string;
  settingsPath: readonly string[];
  declared?: boolean;
  defaultBaseURL?: string;
  baseURLEnv?: readonly string[];
  nativeAuth?: LlmNativeAuth;
  error?: string;
}

export interface LlmModelDiscoveryRequest {
  provider?: string;
  baseURL?: string;
  api?: string;
  apiKey?: string;
  signal?: AbortSignal;
}

export interface LlmDiscoveredModel {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  inputModalities?: readonly ModelModality[];
}

export interface RetryBackoffConfig {
  initialDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
}

export interface RetryPolicyConfig {
  mode?: 'normal' | 'always';
  maxRetries?: number;
  retryableCodes?: readonly string[];
  backoff?: RetryBackoffConfig;
}

export interface ResolvedRetryBackoff {
  readonly initialDelayMs: number;
  readonly maxDelayMs: number;
  readonly jitterRatio: number;
}

export type ResolvedRetryPolicy =
  | ({
      readonly mode: 'normal';
      readonly maxRetries: number;
      readonly retryableCodes: readonly string[];
    } & ResolvedRetryBackoff)
  | ({
      readonly mode: 'always';
    } & ResolvedRetryBackoff);

export interface ImageAttachmentRefLike {
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
}

export interface ImageRequestTarget {
  readonly width: number;
  readonly height: number;
  readonly maxBytes: number;
}

export interface PreparedAdapterCall {
  readonly model: LlmResolvedModelInfo;
  stream(options: GenerateOptions): AsyncIterable<StreamChunk>;
}

/**
 * Provider-neutral LLM failure error compatible with `@deepseek-ai/dsh-llm` `LlmError`.
 */
export class DshLlmError extends Error {
  public readonly code: string;
  public readonly failure: LlmFailure;

  constructor(
    message: string,
    code: string,
    options?: ErrorOptions & {
      status?: number;
      providerRetryAfterMs?: number;
      requestId?: ProviderRequestId;
      offloadImages?: number;
    },
  ) {
    const safeMessage = message && message.length > 0 ? message : 'LLM adapter failed';
    super(safeMessage, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'LlmError';
    this.code = code;
    this.failure = Object.freeze({
      message: safeMessage,
      code,
      ...(options?.status !== undefined ? { status: options.status } : {}),
      ...(options?.providerRetryAfterMs !== undefined
        ? { providerRetryAfterMs: options.providerRetryAfterMs }
        : {}),
      ...(options?.requestId !== undefined ? { requestId: options.requestId } : {}),
      ...(options?.offloadImages !== undefined ? { offloadImages: options.offloadImages } : {}),
    });
  }

  public static fromFailure(failure: LlmFailure, options?: ErrorOptions): DshLlmError {
    return new DshLlmError(failure.message, failure.code, {
      ...options,
      status: failure.status,
      providerRetryAfterMs: failure.providerRetryAfterMs,
      requestId: failure.requestId,
      offloadImages: failure.offloadImages,
    });
  }
}

/**
 * Base adapter class matching `@deepseek-ai/dsh-llm`'s `LlmAdapter` surface.
 */
export abstract class LlmAdapterBase {
  public providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: provider };
  }

  public providerRetryPolicy(_provider: string): ResolvedRetryPolicy | undefined {
    return undefined;
  }

  public imageRequestPricing(_provider: string, _model: string): undefined {
    return undefined;
  }

  public imageRequestTarget(
    _provider: string,
    _model: string,
    image: ImageAttachmentRefLike,
  ): ImageRequestTarget {
    return { width: image.width, height: image.height, maxBytes: image.bytes };
  }

  public async listModels(_provider: string): Promise<readonly LlmModelInfo[]> {
    return [];
  }

  public async resolveModel(
    provider: string,
    model: string,
    _signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    return {
      provider,
      id: model,
      name: model,
    };
  }

  public async prepareCall(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<PreparedAdapterCall> {
    const resolvedModel = await this.resolveModel(provider, model, signal);
    return {
      model: resolvedModel,
      stream: (options: GenerateOptions) => this.stream(options),
    };
  }

  public abstract stream(options: GenerateOptions): AsyncIterable<StreamChunk>;
}

export interface AdapterRegistrationHandle {
  (): void;
  replace(providers: string[]): void;
}

export interface DirectoryRegistrationHandle {
  (): void;
  replace(entries: readonly LlmConfigurableProvider[]): void;
}

export interface CordisLlmService {
  registerAdapter(providers: string[], adapter: LlmAdapterBase): AdapterRegistrationHandle;
  registerConfigurableProviders?(
    entries: readonly LlmConfigurableProvider[],
  ): DirectoryRegistrationHandle;
  registerModelDiscovery?(
    settingsNs: string,
    discover: (
      request: LlmModelDiscoveryRequest,
      signal?: AbortSignal,
    ) => Promise<readonly LlmDiscoveredModel[]>,
  ): () => void;
}

export interface CordisLogger {
  info?(...args: unknown[]): void;
  warn?(...args: unknown[]): void;
  error?(...args: unknown[]): void;
  debug?(...args: unknown[]): void;
}

export interface CordisContext {
  llm: CordisLlmService;
  logger?: CordisLogger;
  settings?: Record<string, unknown>;
  credentials?: Record<string, unknown>;
  on?(event: string, listener: (...args: unknown[]) => void): () => void;
  effect?(callback: () => void | (() => void)): void;
  get?(name: string): unknown;
}
