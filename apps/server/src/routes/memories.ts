import {
  isUnsafeMetadataHost,
  type CreateMemoryInput,
  type MemoryCategory,
  type MemoryEmbeddingConfig,
  type MemoryEmbeddingProvider,
  type MemoryLearningMode,
  type MemoryPromoteTarget,
  type MemoryReflectionModelConfig,
  type MemoryScope,
  type MemorySettingsResponse,
  type UpdateMemoryInput,
} from '@harni/types';
import type { Router } from './router.js';
import { readJsonBody, sendJsonError, sendJsonResponse } from '../utils/http.js';
import { resolveContextWorkspaceRoot } from '../utils/workspaceSecurity.js';
import {
  createReflectionLlmCallerFromConfig,
  resolveReflectionBaseUrl,
} from '../services/reflectionLlmService.js';
import { st } from '../i18n/index.js';

const VALID_QUERY_SCOPES = new Set<string>(['global', 'workspace', 'all']);
const VALID_MUTATION_SCOPES = new Set<string>(['global', 'workspace']);
const VALID_LEARNING_MODES = new Set<string>(['manual', 'light', 'auto']);
const VALID_EMBEDDING_PROVIDERS = new Set<string>(['openai', 'ollama', 'custom']);
const VALID_PROMOTE_TARGETS = new Set<string>(['harnirules', 'skill']);
const MEMORY_EMBEDDING_CREDENTIAL_KEY = 'memory-embedding';
const VALID_CATEGORIES = new Set<string>([
  'preference',
  'fact',
  'procedural',
  'pitfall',
  'decision',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseClampedInt(raw: string | null, defaultValue: number, min: number, max?: number): number {
  if (raw === null || !raw.trim()) return defaultValue;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return defaultValue;
  const floored = Math.max(min, parsed);
  return max !== undefined ? Math.min(max, floored) : floored;
}

function parseStringArrayField(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return null;
    const trimmed = item.trim();
    if (trimmed) result.push(trimmed);
  }
  return result;
}

/**
 * Registers REST API endpoints for Harni's Long-Term Memory system.
 */
export function registerMemoriesRoutes(router: Router): void {
  // Register all static subpaths BEFORE /api/memories/:id to avoid route shadowing.
  // GET /api/memories/settings
  router.get('/api/memories/settings', ({ res, ctx, locale }) => {
    try {
      const response: MemorySettingsResponse = {
        learningMode: ctx.engine.getMemoryLearningMode(),
        embedding: ctx.engine.getMemoryEmbeddingConfig(),
        reflectionModel: ctx.engine.getMemoryReflectionConfig(),
      };
      sendJsonResponse(res, 200, response);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // POST /api/memories/settings
  router.post('/api/memories/settings', async ({ req, res, ctx, locale }) => {
    try {
      let rawBody: unknown;
      try {
        rawBody = await readJsonBody(req, ctx.readBodyOpts);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) {
          sendJsonResponse(res, 400, { error: st(locale, 'http.invalidJsonBody') });
          return;
        }
        throw err;
      }

      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }

      const hasLearningMode = rawBody.learningMode !== undefined;
      const hasEmbedding = rawBody.embedding !== undefined;
      const hasReflectionModel = rawBody.reflectionModel !== undefined;
      if (!hasLearningMode && !hasEmbedding && !hasReflectionModel) {
        sendJsonResponse(res, 400, {
          error: st(locale, 'memories.settingsAtLeastOneField'),
        });
        return;
      }

      let validatedLearningMode: MemoryLearningMode | undefined;
      if (hasLearningMode) {
        const rawLearningMode = rawBody.learningMode;
        if (typeof rawLearningMode !== 'string' || !VALID_LEARNING_MODES.has(rawLearningMode)) {
          sendJsonResponse(res, 400, {
            error: st(locale, 'memories.invalidLearningMode'),
          });
          return;
        }
        validatedLearningMode = rawLearningMode as MemoryLearningMode;
      }

      let validatedEmbedding:
        | {
            enabled: boolean;
            provider: MemoryEmbeddingProvider;
            baseURL: string;
            model: string;
            apiKey?: string;
          }
        | undefined;

      if (hasEmbedding) {
        const rawEmbedding = rawBody.embedding;
        if (!isPlainRecord(rawEmbedding)) {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.embeddingMustBeObject') });
          return;
        }

        if (typeof rawEmbedding.enabled !== 'boolean') {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.embeddingEnabledBoolean') });
          return;
        }

        if (
          typeof rawEmbedding.provider !== 'string' ||
          !VALID_EMBEDDING_PROVIDERS.has(rawEmbedding.provider)
        ) {
          sendJsonResponse(res, 400, {
            error: st(locale, 'memories.invalidEmbeddingProvider'),
          });
          return;
        }

        if (typeof rawEmbedding.baseURL !== 'string') {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.embeddingBaseUrlString') });
          return;
        }
        const trimmedBaseURL = rawEmbedding.baseURL.trim();
        if (rawEmbedding.enabled && !trimmedBaseURL) {
          sendJsonResponse(res, 400, {
            error: st(locale, 'memories.embeddingBaseUrlRequired'),
          });
          return;
        }
        if (trimmedBaseURL) {
          let parsedUrl: URL;
          try {
            parsedUrl = new URL(trimmedBaseURL);
          } catch {
            sendJsonResponse(res, 400, { error: st(locale, 'memories.embeddingBaseUrlInvalid') });
            return;
          }
          if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
            sendJsonResponse(res, 400, {
              error: st(locale, 'memories.embeddingBaseUrlProtocol'),
            });
            return;
          }
          if (isUnsafeMetadataHost(parsedUrl.hostname)) {
            sendJsonResponse(res, 400, {
              error: st(locale, 'memories.embeddingBaseUrlUnsafe'),
            });
            return;
          }
        }

        if (typeof rawEmbedding.model !== 'string') {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.embeddingModelString') });
          return;
        }
        const trimmedModel = rawEmbedding.model.trim();
        if (rawEmbedding.enabled && !trimmedModel) {
          sendJsonResponse(res, 400, {
            error: st(locale, 'memories.embeddingModelRequired'),
          });
          return;
        }

        if (rawEmbedding.apiKey !== undefined && typeof rawEmbedding.apiKey !== 'string') {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.embeddingApiKeyString') });
          return;
        }

        validatedEmbedding = {
          enabled: rawEmbedding.enabled,
          provider: rawEmbedding.provider as MemoryEmbeddingProvider,
          baseURL: trimmedBaseURL,
          model: trimmedModel,
          ...(typeof rawEmbedding.apiKey === 'string' ? { apiKey: rawEmbedding.apiKey } : {}),
        };
      }

      let validatedReflectionModel: MemoryReflectionModelConfig | undefined;
      if (hasReflectionModel) {
        const rawReflection = rawBody.reflectionModel;
        if (!isPlainRecord(rawReflection)) {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.reflectionModelObject') });
          return;
        }
        if (rawReflection.provider !== undefined && typeof rawReflection.provider !== 'string') {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.reflectionProviderString') });
          return;
        }
        if (rawReflection.model !== undefined && typeof rawReflection.model !== 'string') {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.reflectionModelString') });
          return;
        }

        const provider =
          typeof rawReflection.provider === 'string' ? rawReflection.provider.trim() : '';
        const model = typeof rawReflection.model === 'string' ? rawReflection.model.trim() : '';

        if (provider === 'antigravity') {
          sendJsonResponse(res, 400, {
            error: st(locale, 'memories.reflectionAntigravityUnsupported'),
          });
          return;
        }
        if (provider && !model) {
          sendJsonResponse(res, 400, {
            error: st(locale, 'memories.reflectionModelRequired'),
          });
          return;
        }

        validatedReflectionModel = provider ? { provider, model } : {};
      }

      if (validatedLearningMode !== undefined) {
        ctx.engine.setMemoryLearningMode(validatedLearningMode);
        ctx.dbService.saveSettings({ memory_learning_mode: validatedLearningMode });
      }

      if (validatedEmbedding !== undefined) {
        const existingKey =
          ctx.dbService.getApiKey(MEMORY_EMBEDDING_CREDENTIAL_KEY, { oauthFallback: false }) ||
          undefined;
        let effectiveApiKey = existingKey;

        if (typeof validatedEmbedding.apiKey === 'string') {
          if (validatedEmbedding.apiKey === '') {
            ctx.dbService.deleteApiKey(MEMORY_EMBEDDING_CREDENTIAL_KEY);
            effectiveApiKey = undefined;
          } else if (
            validatedEmbedding.apiKey.trim() &&
            !validatedEmbedding.apiKey.includes('••') &&
            !validatedEmbedding.apiKey.includes('***')
          ) {
            const trimmedKey = validatedEmbedding.apiKey.trim();
            ctx.dbService.setApiKey(MEMORY_EMBEDDING_CREDENTIAL_KEY, trimmedKey);
            effectiveApiKey = trimmedKey;
          }
        }

        const persistedConfig = {
          enabled: validatedEmbedding.enabled,
          provider: validatedEmbedding.provider,
          baseURL: validatedEmbedding.baseURL,
          model: validatedEmbedding.model,
        };
        ctx.dbService.saveSettings({
          memory_embedding_config: JSON.stringify(persistedConfig),
        });

        const engineConfig: MemoryEmbeddingConfig = {
          ...persistedConfig,
          ...(effectiveApiKey ? { apiKey: effectiveApiKey } : {}),
        };
        ctx.engine.setMemoryEmbeddingConfig(engineConfig);
      }

      if (validatedReflectionModel !== undefined) {
        ctx.dbService.saveSettings({
          memory_reflection_config: JSON.stringify(validatedReflectionModel),
        });
        ctx.engine.setMemoryReflectionConfig(validatedReflectionModel);
        ctx.engine.setReflectionLlmCaller(
          createReflectionLlmCallerFromConfig(
            validatedReflectionModel,
            ctx.dbService,
            ctx.workspaceRoot,
            () => ctx.engine.isLocalOnlyMode(),
          ),
          validatedReflectionModel.provider
            ? resolveReflectionBaseUrl(validatedReflectionModel.provider, ctx.dbService)
            : undefined,
        );
      }

      sendJsonResponse(res, 200, {
        success: true,
        learningMode: ctx.engine.getMemoryLearningMode(),
        embedding: ctx.engine.getMemoryEmbeddingConfig(),
        reflectionModel: ctx.engine.getMemoryReflectionConfig(),
      });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // GET /api/memories/episodes
  router.get('/api/memories/episodes', ({ res, url, ctx, locale }) => {
    try {
      if (!ctx.engine.getMemoryService()) {
        sendJsonResponse(res, 503, { error: st(locale, 'memories.serviceUnavailable') });
        return;
      }

      const q = url.searchParams.get('q')?.trim() || '';
      const rawWorkspaceRoot = url.searchParams.get('workspaceRoot')?.trim() || undefined;
      const excludeSessionId = url.searchParams.get('excludeSessionId')?.trim() || undefined;
      const limit = parseClampedInt(url.searchParams.get('limit'), 5, 1, 15);
      const workspaceRoot = resolveContextWorkspaceRoot(ctx, rawWorkspaceRoot);

      const episodes = ctx.engine.searchMemoryEpisodes({
        query: q,
        workspaceRoot,
        ...(excludeSessionId ? { excludeSessionId } : {}),
        limit,
      });

      sendJsonResponse(res, 200, { episodes });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // POST /api/memories/check-staleness
  router.post('/api/memories/check-staleness', async ({ req, res, ctx, locale }) => {
    try {
      if (!ctx.engine.getMemoryService()) {
        sendJsonResponse(res, 503, { error: st(locale, 'memories.serviceUnavailable') });
        return;
      }

      let rawBody: unknown;
      try {
        rawBody = await readJsonBody(req, ctx.readBodyOpts);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) {
          sendJsonResponse(res, 400, { error: st(locale, 'http.invalidJsonBody') });
          return;
        }
        throw err;
      }

      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }

      if (rawBody.workspaceRoot !== undefined && typeof rawBody.workspaceRoot !== 'string') {
        sendJsonResponse(res, 400, { error: st(locale, 'memories.workspaceRootString') });
        return;
      }

      const requestedRoot =
        typeof rawBody.workspaceRoot === 'string' && rawBody.workspaceRoot.trim()
          ? rawBody.workspaceRoot.trim()
          : undefined;
      const authorizedRoot = resolveContextWorkspaceRoot(ctx, requestedRoot);
      const report = await ctx.engine.checkMemoryStaleness(authorizedRoot);
      sendJsonResponse(res, 200, report);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // POST /api/memories/reindex-embeddings
  router.post('/api/memories/reindex-embeddings', async ({ req, res, ctx, locale }) => {
    try {
      if (!ctx.engine.getMemoryService()) {
        sendJsonResponse(res, 503, { error: st(locale, 'memories.serviceUnavailable') });
        return;
      }

      let rawBody: unknown;
      try {
        rawBody = await readJsonBody(req, ctx.readBodyOpts);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) {
          sendJsonResponse(res, 400, { error: st(locale, 'http.invalidJsonBody') });
          return;
        }
        throw err;
      }

      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }

      if (rawBody.workspaceRoot !== undefined && typeof rawBody.workspaceRoot !== 'string') {
        sendJsonResponse(res, 400, { error: st(locale, 'memories.workspaceRootString') });
        return;
      }

      const requestedRoot =
        typeof rawBody.workspaceRoot === 'string' && rawBody.workspaceRoot.trim()
          ? rawBody.workspaceRoot.trim()
          : undefined;
      const authorizedRoot = resolveContextWorkspaceRoot(ctx, requestedRoot);
      const result = await ctx.engine.reindexMemoryEmbeddings(authorizedRoot);
      sendJsonResponse(res, 200, result);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // GET /api/memories
  router.get('/api/memories', async ({ res, url, ctx, locale }) => {
    try {
      const memoryService = ctx.engine.getMemoryService();
      if (!memoryService) {
        sendJsonResponse(res, 503, { error: st(locale, 'memories.serviceUnavailable') });
        return;
      }

      const q = url.searchParams.get('q')?.trim() || undefined;
      const rawScope = url.searchParams.get('scope')?.trim();
      const rawCategory = url.searchParams.get('category')?.trim();
      const rawWorkspaceRoot = url.searchParams.get('workspaceRoot')?.trim() || undefined;
      const rawPinned = url.searchParams.get('pinned')?.trim();

      let scope: MemoryScope | 'all' | undefined;
      if (rawScope) {
        if (!VALID_QUERY_SCOPES.has(rawScope)) {
          sendJsonResponse(res, 400, {
            error: st(locale, 'memories.invalidQueryScope', { scope: rawScope }),
          });
          return;
        }
        scope = rawScope as MemoryScope | 'all';
      }

      let category: MemoryCategory | undefined;
      if (rawCategory) {
        if (!VALID_CATEGORIES.has(rawCategory)) {
          sendJsonResponse(res, 400, {
            error: st(locale, 'memories.invalidCategoryWithVal', { category: rawCategory }),
          });
          return;
        }
        category = rawCategory as MemoryCategory;
      }

      const workspaceRoot = resolveContextWorkspaceRoot(ctx, rawWorkspaceRoot);
      const pinnedOnly = rawPinned === 'true' ? true : undefined;
      const limit = parseClampedInt(url.searchParams.get('limit'), 50, 1, 200);
      const offset = parseClampedInt(url.searchParams.get('offset'), 0, 0);

      const result = await memoryService.searchMemoriesHybrid({
        ...(q ? { query: q } : {}),
        ...(scope ? { scope } : {}),
        ...(category ? { category } : {}),
        workspaceRoot,
        ...(pinnedOnly ? { pinnedOnly: true } : {}),
        limit,
        offset,
        recordAccess: false,
      });

      sendJsonResponse(res, 200, result);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // POST /api/memories
  router.post('/api/memories', async ({ req, res, ctx, locale }) => {
    try {
      const memoryService = ctx.engine.getMemoryService();
      if (!memoryService) {
        sendJsonResponse(res, 503, { error: st(locale, 'memories.serviceUnavailable') });
        return;
      }

      let rawBody: unknown;
      try {
        rawBody = await readJsonBody(req, ctx.readBodyOpts);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) {
          sendJsonResponse(res, 400, { error: st(locale, 'http.invalidJsonBody') });
          return;
        }
        throw err;
      }

      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }

      const {
        title,
        content,
        scope: rawScope,
        category: rawCategory,
        workspaceRoot: rawWorkspaceRoot,
        triggerCondition,
        tags,
        relatedFiles,
        pinned,
        confidence,
      } = rawBody;

      if (typeof title !== 'string' || !title.trim()) {
        sendJsonResponse(res, 400, { error: st(locale, 'memories.titleRequired') });
        return;
      }

      if (typeof content !== 'string' || !content.trim()) {
        sendJsonResponse(res, 400, { error: st(locale, 'memories.contentRequired') });
        return;
      }

      let scope: MemoryScope = 'workspace';
      if (rawScope !== undefined) {
        if (typeof rawScope !== 'string' || !VALID_MUTATION_SCOPES.has(rawScope)) {
          sendJsonResponse(res, 400, {
            error: st(locale, 'memories.invalidMutationScope'),
          });
          return;
        }
        scope = rawScope as MemoryScope;
      }

      let category: MemoryCategory = 'fact';
      if (rawCategory !== undefined) {
        if (typeof rawCategory !== 'string' || !VALID_CATEGORIES.has(rawCategory)) {
          sendJsonResponse(res, 400, {
            error: st(locale, 'memories.invalidCategory'),
          });
          return;
        }
        category = rawCategory as MemoryCategory;
      }

      let parsedTags: string[] | undefined;
      if (tags !== undefined) {
        const cleaned = parseStringArrayField(tags);
        if (cleaned === null) {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.tagsArray') });
          return;
        }
        parsedTags = cleaned;
      }

      let parsedRelatedFiles: string[] | undefined;
      if (relatedFiles !== undefined) {
        const cleaned = parseStringArrayField(relatedFiles);
        if (cleaned === null) {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.relatedFilesArray') });
          return;
        }
        parsedRelatedFiles = cleaned;
      }

      if (pinned !== undefined && typeof pinned !== 'boolean') {
        sendJsonResponse(res, 400, { error: st(locale, 'memories.pinnedBoolean') });
        return;
      }

      if (
        confidence !== undefined &&
        (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1)
      ) {
        sendJsonResponse(res, 400, {
          error: st(locale, 'memories.confidenceRange'),
        });
        return;
      }

      if (
        triggerCondition !== undefined &&
        triggerCondition !== null &&
        typeof triggerCondition !== 'string'
      ) {
        sendJsonResponse(res, 400, { error: st(locale, 'memories.triggerConditionString') });
        return;
      }

      if (rawWorkspaceRoot !== undefined && typeof rawWorkspaceRoot !== 'string') {
        sendJsonResponse(res, 400, { error: st(locale, 'memories.workspaceRootString') });
        return;
      }

      let resolvedWorkspaceRoot: string | undefined;
      if (scope === 'workspace') {
        const requestedRoot =
          typeof rawWorkspaceRoot === 'string' && rawWorkspaceRoot.trim()
            ? rawWorkspaceRoot.trim()
            : undefined;
        resolvedWorkspaceRoot = resolveContextWorkspaceRoot(ctx, requestedRoot);
      }

      const input: CreateMemoryInput = {
        scope,
        ...(resolvedWorkspaceRoot !== undefined ? { workspaceRoot: resolvedWorkspaceRoot } : {}),
        category,
        title: title.trim(),
        content,
        ...(typeof triggerCondition === 'string' && triggerCondition.trim()
          ? { triggerCondition: triggerCondition.trim() }
          : {}),
        ...(parsedTags !== undefined ? { tags: parsedTags } : {}),
        ...(parsedRelatedFiles !== undefined ? { relatedFiles: parsedRelatedFiles } : {}),
        ...(pinned !== undefined ? { pinned } : {}),
        ...(typeof confidence === 'number' ? { confidence } : {}),
        source: 'user_ui',
      };

      const memory = memoryService.saveMemory(input);
      sendJsonResponse(res, 201, { memory });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // PATCH /api/memories/:id
  router.patch('/api/memories/:id', async ({ req, res, params, ctx, locale }) => {
    try {
      const memoryService = ctx.engine.getMemoryService();
      if (!memoryService) {
        sendJsonResponse(res, 503, { error: st(locale, 'memories.serviceUnavailable') });
        return;
      }

      const id = params.id?.trim();
      if (!id) {
        sendJsonResponse(res, 400, { error: st(locale, 'memories.idRequired') });
        return;
      }

      let rawBody: unknown;
      try {
        rawBody = await readJsonBody(req, ctx.readBodyOpts);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) {
          sendJsonResponse(res, 400, { error: st(locale, 'http.invalidJsonBody') });
          return;
        }
        throw err;
      }

      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }

      const patch: UpdateMemoryInput = {};

      if (rawBody.scope !== undefined) {
        if (typeof rawBody.scope !== 'string' || !VALID_MUTATION_SCOPES.has(rawBody.scope)) {
          sendJsonResponse(res, 400, {
            error: st(locale, 'memories.invalidMutationScope'),
          });
          return;
        }
        patch.scope = rawBody.scope as MemoryScope;
      }

      if (rawBody.category !== undefined) {
        if (typeof rawBody.category !== 'string' || !VALID_CATEGORIES.has(rawBody.category)) {
          sendJsonResponse(res, 400, {
            error: st(locale, 'memories.invalidCategory'),
          });
          return;
        }
        patch.category = rawBody.category as MemoryCategory;
      }

      if (rawBody.title !== undefined) {
        if (typeof rawBody.title !== 'string' || !rawBody.title.trim()) {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.titleNonEmpty') });
          return;
        }
        patch.title = rawBody.title.trim();
      }

      if (rawBody.content !== undefined) {
        if (typeof rawBody.content !== 'string' || !rawBody.content.trim()) {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.contentNonEmpty') });
          return;
        }
        patch.content = rawBody.content;
      }

      if (rawBody.triggerCondition !== undefined) {
        if (rawBody.triggerCondition === null) {
          patch.triggerCondition = null;
        } else if (typeof rawBody.triggerCondition === 'string') {
          patch.triggerCondition = rawBody.triggerCondition.trim() || null;
        } else {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.triggerConditionStringOrNull') });
          return;
        }
      }

      if (rawBody.tags !== undefined) {
        const cleaned = parseStringArrayField(rawBody.tags);
        if (cleaned === null) {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.tagsArray') });
          return;
        }
        patch.tags = cleaned;
      }

      if (rawBody.relatedFiles !== undefined) {
        const cleaned = parseStringArrayField(rawBody.relatedFiles);
        if (cleaned === null) {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.relatedFilesArray') });
          return;
        }
        patch.relatedFiles = cleaned;
      }

      if (rawBody.pinned !== undefined) {
        if (typeof rawBody.pinned !== 'boolean') {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.pinnedBoolean') });
          return;
        }
        patch.pinned = rawBody.pinned;
      }

      if (rawBody.confidence !== undefined) {
        if (
          typeof rawBody.confidence !== 'number' ||
          !Number.isFinite(rawBody.confidence) ||
          rawBody.confidence < 0 ||
          rawBody.confidence > 1
        ) {
          sendJsonResponse(res, 400, {
            error: st(locale, 'memories.confidenceRange'),
          });
          return;
        }
        patch.confidence = rawBody.confidence;
      }

      const existing = memoryService.getMemory(id);
      if (!existing) {
        sendJsonResponse(res, 404, { error: st(locale, 'memories.notFound') });
        return;
      }

      if (existing.scope === 'workspace' && existing.workspaceRoot) {
        resolveContextWorkspaceRoot(ctx, existing.workspaceRoot);
      }

      const effectiveScope = patch.scope ?? existing.scope;

      if (rawBody.workspaceRoot !== undefined) {
        if (typeof rawBody.workspaceRoot !== 'string') {
          sendJsonResponse(res, 400, { error: st(locale, 'memories.workspaceRootString') });
          return;
        }
        if (effectiveScope === 'workspace') {
          const requestedRoot = rawBody.workspaceRoot.trim() || undefined;
          patch.workspaceRoot = resolveContextWorkspaceRoot(ctx, requestedRoot);
        }
      } else if (patch.scope === 'workspace' && !existing.workspaceRoot) {
        patch.workspaceRoot = resolveContextWorkspaceRoot(ctx, undefined);
      }

      const memory = memoryService.updateMemory(id, patch);
      if (!memory) {
        sendJsonResponse(res, 404, { error: st(locale, 'memories.notFound') });
        return;
      }

      sendJsonResponse(res, 200, { memory });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // DELETE /api/memories/:id
  router.delete('/api/memories/:id', ({ res, params, ctx, locale }) => {
    try {
      const memoryService = ctx.engine.getMemoryService();
      if (!memoryService) {
        sendJsonResponse(res, 503, { error: st(locale, 'memories.serviceUnavailable') });
        return;
      }

      const id = params.id?.trim();
      if (!id) {
        sendJsonResponse(res, 400, { error: st(locale, 'memories.idRequired') });
        return;
      }

      const existing = memoryService.getMemory(id);
      if (!existing) {
        sendJsonResponse(res, 404, { error: st(locale, 'memories.notFound') });
        return;
      }

      if (existing.scope === 'workspace' && existing.workspaceRoot) {
        resolveContextWorkspaceRoot(ctx, existing.workspaceRoot);
      }

      const deleted = memoryService.deleteMemory(id);
      if (!deleted) {
        sendJsonResponse(res, 404, { error: st(locale, 'memories.notFound') });
        return;
      }

      sendJsonResponse(res, 200, { success: true, id });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // POST /api/memories/:id/verify
  router.post('/api/memories/:id/verify', async ({ req, res, params, ctx, locale }) => {
    try {
      const memoryService = ctx.engine.getMemoryService();
      if (!memoryService) {
        sendJsonResponse(res, 503, { error: st(locale, 'memories.serviceUnavailable') });
        return;
      }

      const id = params.id?.trim();
      if (!id) {
        sendJsonResponse(res, 400, { error: st(locale, 'memories.idRequired') });
        return;
      }

      let rawBody: unknown;
      try {
        rawBody = await readJsonBody(req, ctx.readBodyOpts);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) {
          sendJsonResponse(res, 400, { error: st(locale, 'http.invalidJsonBody') });
          return;
        }
        throw err;
      }

      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }

      if (rawBody.workspaceRoot !== undefined && typeof rawBody.workspaceRoot !== 'string') {
        sendJsonResponse(res, 400, { error: st(locale, 'memories.workspaceRootString') });
        return;
      }

      const requestedRoot =
        typeof rawBody.workspaceRoot === 'string' && rawBody.workspaceRoot.trim()
          ? rawBody.workspaceRoot.trim()
          : undefined;
      const authorizedRoot = resolveContextWorkspaceRoot(ctx, requestedRoot);

      const existing = memoryService.getMemory(id);
      if (!existing) {
        sendJsonResponse(res, 404, { error: st(locale, 'memories.notFound') });
        return;
      }

      if (existing.scope === 'workspace' && existing.workspaceRoot) {
        resolveContextWorkspaceRoot(ctx, existing.workspaceRoot);
      }

      const memory = await ctx.engine.verifyMemory(id, authorizedRoot);
      if (!memory) {
        sendJsonResponse(res, 404, { error: st(locale, 'memories.notFound') });
        return;
      }

      sendJsonResponse(res, 200, { memory });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // POST /api/memories/:id/promote
  router.post('/api/memories/:id/promote', async ({ req, res, params, ctx, locale }) => {
    try {
      const id = params.id?.trim();
      if (!id) {
        sendJsonResponse(res, 400, { error: st(locale, 'memories.idRequired') });
        return;
      }

      let rawBody: unknown;
      try {
        rawBody = await readJsonBody(req, ctx.readBodyOpts);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) {
          sendJsonResponse(res, 400, { error: st(locale, 'http.invalidJsonBody') });
          return;
        }
        throw err;
      }

      if (!isPlainRecord(rawBody)) {
        sendJsonResponse(res, 400, { error: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }

      const rawTarget = rawBody.target;
      if (typeof rawTarget !== 'string' || !VALID_PROMOTE_TARGETS.has(rawTarget)) {
        sendJsonResponse(res, 400, {
          error: st(locale, 'memories.invalidPromoteTarget'),
        });
        return;
      }
      const target = rawTarget as MemoryPromoteTarget;

      if (rawBody.workspaceRoot !== undefined && typeof rawBody.workspaceRoot !== 'string') {
        sendJsonResponse(res, 400, { error: st(locale, 'memories.workspaceRootString') });
        return;
      }

      const requestedRoot =
        typeof rawBody.workspaceRoot === 'string' && rawBody.workspaceRoot.trim()
          ? rawBody.workspaceRoot.trim()
          : undefined;
      const authorizedRoot = resolveContextWorkspaceRoot(ctx, requestedRoot);

      const memoryService = ctx.engine.getMemoryService();
      if (!memoryService) {
        sendJsonResponse(res, 503, { error: st(locale, 'memories.serviceUnavailable') });
        return;
      }

      const existing = memoryService.getMemory(id);
      if (!existing) {
        sendJsonResponse(res, 404, { error: st(locale, 'memories.notFound') });
        return;
      }

      if (existing.scope === 'workspace' && existing.workspaceRoot) {
        resolveContextWorkspaceRoot(ctx, existing.workspaceRoot);
      }

      const result = await ctx.engine.promoteMemory(id, target, authorizedRoot);
      sendJsonResponse(res, 200, result);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });
}
