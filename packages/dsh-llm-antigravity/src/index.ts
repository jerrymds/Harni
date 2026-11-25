import {
  ANTIGRAVITY_DEFAULT_MODELS,
  AntigravityDshAdapter,
  DEFAULT_AGY_CONTEXT_WINDOW,
  DEFAULT_AGY_IDLE_TIMEOUT_MS,
  DEFAULT_AGY_MAX_TOKENS,
  DEFAULT_AGY_STARTUP_TIMEOUT_MS,
  type AntigravityCatalogModel,
  type AntigravityConnectionOptions,
  type AntigravityReasoningEffort,
} from './adapter.js';
import type {
  CordisContext,
  ResolvedRetryPolicy,
  RetryPolicyConfig,
} from './dshTypes.js';

export * from './adapter.js';
export * from './agyAcpSession.js';
export * from './agyBinaryResolver.js';
export * from './dshTypes.js';
export * from './promptBuilder.js';

export const name = 'llm-antigravity';
export const inject = ['llm'];
export const DEFAULT_PROVIDER = 'antigravity';

export interface Config {
  /** Provider route ID(s) served by this adapter; defaults to `['antigravity']`. */
  providers?: string[];
  /** Single provider route ID shorthand when `providers` is omitted; defaults to `'antigravity'`. */
  provider?: string;
  /** Human-readable provider display name in selectors and settings. */
  displayName?: string;
  /** Explicit path to the local `agy` executable (otherwise auto-detected). */
  agyPath?: string;
  /** Custom `--gemini-dir` isolation directory; empty string uses `~/.gemini` directly. */
  geminiDir?: string;
  /** Execution mode: `'direct'` disables `agy` built-in tools (default for dsh tool loop); `'acp'` leaves them enabled. */
  mode?: 'direct' | 'acp';
  /** Passes `--dangerously-skip-permissions` to `agy acp` (default `true`). */
  dangerouslySkipPermissions?: boolean;
  /** Default reasoning effort for models supporting dynamic thinking depth (default `'medium'`). */
  reasoningEffort?: AntigravityReasoningEffort;
  /** Default per-request output cap advertised to dsh (default `8192`). */
  maxTokens?: number;
  /** Fallback context window for unlisted models (default `1048576`). */
  defaultContextWindow?: number;
  /** Advisory catalog models; defaults to Antigravity curated Gemini/Claude/GPT-OSS entries. */
  models?: AntigravityCatalogModel[];
  /** ACP handshake startup timeout in ms (default `30000`). */
  startupTimeoutMs?: number;
  /** Stream idle timeout per turn in ms (default `300000`). */
  streamIdleTimeoutMs?: number;
  /** Optional default workspace directory passed as ACP `cwd` / `--add-dir`. */
  workspaceDir?: string;
  /** Additional directories passed via `--add-dir`. */
  addDirs?: string[];
  /** Optional `--agent` flag passed to `agy acp`. */
  agent?: string;
  /** Optional provider retry policy configuration. */
  retryPolicy?: RetryPolicyConfig;
}

const DEFAULT_RETRYABLE_CODES: readonly string[] = Object.freeze([
  'EMPTY_RESPONSE',
  'RATE_LIMIT',
  'SERVER',
  'TIMEOUT',
  'TRANSPORT',
]);

const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_POLICY: Extract<ResolvedRetryPolicy, { mode: 'normal' }> = Object.freeze({
  mode: 'normal',
  maxRetries: DEFAULT_MAX_RETRIES,
  retryableCodes: DEFAULT_RETRYABLE_CODES,
  initialDelayMs: 500,
  maxDelayMs: 10_000,
  jitterRatio: 0.1,
});

function resolveRetryPolicy(raw?: RetryPolicyConfig): ResolvedRetryPolicy {
  if (!raw) {
    return DEFAULT_RETRY_POLICY;
  }

  const initialDelayMs = raw.backoff?.initialDelayMs ?? DEFAULT_RETRY_POLICY.initialDelayMs;
  const maxDelayMs = raw.backoff?.maxDelayMs ?? DEFAULT_RETRY_POLICY.maxDelayMs;
  const jitterRatio = raw.backoff?.jitterRatio ?? DEFAULT_RETRY_POLICY.jitterRatio;

  if (!Number.isFinite(initialDelayMs) || initialDelayMs <= 0) {
    throw new Error('llm-antigravity: retryPolicy.backoff.initialDelayMs must be a positive finite number');
  }
  if (!Number.isFinite(maxDelayMs) || maxDelayMs <= 0) {
    throw new Error('llm-antigravity: retryPolicy.backoff.maxDelayMs must be a positive finite number');
  }
  if (initialDelayMs > maxDelayMs) {
    throw new Error('llm-antigravity: retryPolicy.backoff.initialDelayMs must be <= maxDelayMs');
  }
  if (!Number.isFinite(jitterRatio) || jitterRatio < 0 || jitterRatio > 1) {
    throw new Error('llm-antigravity: retryPolicy.backoff.jitterRatio must be between 0 and 1');
  }

  if (raw.mode === 'always') {
    return Object.freeze({
      mode: 'always',
      initialDelayMs,
      maxDelayMs,
      jitterRatio,
    });
  }

  const maxRetries = raw.maxRetries ?? DEFAULT_RETRY_POLICY.maxRetries;
  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0) {
    throw new Error('llm-antigravity: retryPolicy.maxRetries must be a non-negative integer');
  }

  const retryableCodes =
    raw.retryableCodes && raw.retryableCodes.length > 0
      ? Object.freeze([...raw.retryableCodes])
      : DEFAULT_RETRYABLE_CODES;

  return Object.freeze({
    mode: 'normal',
    maxRetries,
    retryableCodes,
    initialDelayMs,
    maxDelayMs,
    jitterRatio,
  });
}

function validatePositiveInt(value: number | undefined, fallback: number, fieldName: string): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`llm-antigravity: ${fieldName} must be a positive integer`);
  }
  return value;
}

function resolveCatalogModels(models?: AntigravityCatalogModel[]): readonly AntigravityCatalogModel[] {
  if (!models) return ANTIGRAVITY_DEFAULT_MODELS;
  const seen = new Set<string>();
  return models.map((model) => {
    if (!model.id || model.id.trim().length === 0) {
      throw new Error('llm-antigravity: catalog model ids must be non-empty');
    }
    const key = model.id.toLowerCase();
    if (seen.has(key)) {
      throw new Error(`llm-antigravity: duplicate catalog model "${model.id}"`);
    }
    seen.add(key);
    return {
      id: model.id,
      ...(model.name !== undefined ? { name: model.name } : {}),
      ...(model.description !== undefined ? { description: model.description } : {}),
      ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
      ...(model.maxTokens !== undefined ? { maxTokens: model.maxTokens } : {}),
    };
  });
}

/**
 * Validates and resolves raw plugin configuration into immutable connection options.
 */
export function resolveAdapterOptions(config: Config = {}): AntigravityConnectionOptions {
  const effort = config.reasoningEffort ?? 'medium';
  if (effort !== 'off' && effort !== 'low' && effort !== 'medium' && effort !== 'high') {
    throw new Error(`llm-antigravity: unsupported default reasoningEffort "${String(effort)}"`);
  }

  const mode = config.mode ?? 'direct';
  if (mode !== 'direct' && mode !== 'acp') {
    throw new Error(`llm-antigravity: mode must be 'direct' or 'acp'`);
  }

  return {
    providerName: config.displayName?.trim() || 'Antigravity (ACP)',
    agyPath: config.agyPath?.trim() || undefined,
    geminiDir: config.geminiDir,
    mode,
    dangerouslySkipPermissions: config.dangerouslySkipPermissions ?? true,
    defaultReasoningEffort: effort,
    maxTokens: validatePositiveInt(config.maxTokens, DEFAULT_AGY_MAX_TOKENS, 'maxTokens'),
    defaultContextWindow: validatePositiveInt(
      config.defaultContextWindow,
      DEFAULT_AGY_CONTEXT_WINDOW,
      'defaultContextWindow',
    ),
    models: resolveCatalogModels(config.models),
    startupTimeoutMs: validatePositiveInt(
      config.startupTimeoutMs,
      DEFAULT_AGY_STARTUP_TIMEOUT_MS,
      'startupTimeoutMs',
    ),
    streamIdleTimeoutMs: validatePositiveInt(
      config.streamIdleTimeoutMs,
      DEFAULT_AGY_IDLE_TIMEOUT_MS,
      'streamIdleTimeoutMs',
    ),
    workspaceDir: config.workspaceDir?.trim() || undefined,
    addDirs: config.addDirs?.map((d) => d.trim()).filter(Boolean),
    agent: config.agent?.trim() || undefined,
    retryPolicy: resolveRetryPolicy(config.retryPolicy),
  };
}

/**
 * Cordis plugin entry point for DeepSeek Harness (`dsh`).
 */
export function apply(ctx: CordisContext, config: Config = {}): void {
  const resolved = resolveAdapterOptions(config);
  const routes =
    config.providers && config.providers.length > 0
      ? config.providers.map((p) => p.trim()).filter(Boolean)
      : [config.provider?.trim() || DEFAULT_PROVIDER];

  if (routes.length === 0) {
    throw new Error('llm-antigravity: at least one provider route must be configured');
  }

  const adapter = new AntigravityDshAdapter({
    options: () => resolved,
  });

  if (typeof ctx.llm.registerConfigurableProviders === 'function') {
    ctx.llm.registerConfigurableProviders(
      routes.map((provider) => ({
        provider,
        displayName: resolved.providerName,
        settingsNs: name,
        settingsPath: [],
        declared: false,
        defaultBaseURL: 'agy://acp',
        baseURLEnv: ['AGY_BINARY_PATH', 'ANTIGRAVITY_GEMINI_DIR'],
        nativeAuth: {
          env: ['AGY_BINARY_PATH', 'ANTIGRAVITY_GEMINI_DIR'],
          oauth: true,
        },
      })),
    );
  }

  if (typeof ctx.llm.registerModelDiscovery === 'function') {
    ctx.llm.registerModelDiscovery(name, (request, signal) => adapter.discoverModels(request, signal));
  }

  ctx.llm.registerAdapter(routes, adapter);

  const cleanup = () => {
    void adapter.dispose();
  };

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => cleanup);
  } else if (typeof ctx.on === 'function') {
    ctx.on('dispose', cleanup);
  }
}
