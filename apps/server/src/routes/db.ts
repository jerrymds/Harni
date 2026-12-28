import * as path from 'node:path';
import type { AgentCoreEngine } from '@harni/agent-core';
import {
  isUnsafeMetadataHost,
  type AppLocale,
  type ChatMessage,
  type ChatSession,
  type MemoryEmbeddingConfig,
  type MemoryEmbeddingProvider,
  type MemoryLearningMode,
  type WorkspaceFolder,
} from '@harni/types';
import type { Router } from './router.js';
import type { DBService } from '../services/dbService.js';
import type { ServerContext } from '../types/server.js';
import { readJsonBody, sendJsonError, sendJsonResponse } from '../utils/http.js';
import { assertValidFolderPath } from '../utils/workspaceSecurity.js';
import { st } from '../i18n/index.js';
import {
  SANDBOX_SETTINGS_KEY,
  syncSandboxConfigFromDb,
  validateAndNormalizeSandboxPayload,
} from './sandbox.js';
import {
  HOOKS_SETTINGS_KEY,
  syncHooksConfigFromDb,
  validateAndNormalizeHooksPayload,
} from './hooks.js';
import {
  DECISION_SETTINGS_KEY,
  readStoredDecisionConfig,
  syncDecisionConfigFromDb,
  validateStoredDecisionSettingsPayload,
} from './decision.js';
import {
  createReflectionLlmCallerFromConfig,
  resolveReflectionBaseUrl,
} from '../services/reflectionLlmService.js';

export const MEMORY_EMBEDDING_SETTINGS_KEY = 'memory_embedding_config';
export const MEMORY_REFLECTION_SETTINGS_KEY = 'memory_reflection_config';
const VALID_EMBEDDING_PROVIDERS = new Set<string>(['openai', 'ollama', 'custom']);

export function syncMemoryEmbeddingConfigFromDb(
  dbService: DBService,
  engine: AgentCoreEngine,
): void {
  const raw = dbService.getSetting(MEMORY_EMBEDDING_SETTINGS_KEY);
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const rec = parsed as Record<string, unknown>;
    const provider: MemoryEmbeddingProvider =
      rec.provider === 'openai' || rec.provider === 'ollama' || rec.provider === 'custom'
        ? rec.provider
        : 'openai';
    const baseURL = typeof rec.baseURL === 'string' ? rec.baseURL.trim() : '';
    if (baseURL) {
      const parsedUrl = new URL(baseURL);
      if (
        (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') ||
        isUnsafeMetadataHost(parsedUrl.hostname)
      ) {
        console.warn('[DB Route] Ignored unsafe memory_embedding_config baseURL');
        return;
      }
    }
    const storedApiKey =
      dbService.getApiKey('memory-embedding', { oauthFallback: false }) || undefined;
    const embeddingConfig: MemoryEmbeddingConfig = {
      enabled: typeof rec.enabled === 'boolean' ? rec.enabled : false,
      provider,
      baseURL,
      model: typeof rec.model === 'string' ? rec.model : '',
      ...(storedApiKey ? { apiKey: storedApiKey } : {}),
    };
    engine.setMemoryEmbeddingConfig(embeddingConfig);
  } catch (err) {
    console.warn('[DB Route] Failed to parse memory_embedding_config from database:', err);
  }
}

export function syncMemoryReflectionConfigFromDb(
  dbService: DBService,
  engine: AgentCoreEngine,
  workspaceRoot: string,
): void {
  const raw = dbService.getSetting(MEMORY_REFLECTION_SETTINGS_KEY);
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const rec = parsed as Record<string, unknown>;
    const provider = typeof rec.provider === 'string' ? rec.provider.trim() : '';
    const model = typeof rec.model === 'string' ? rec.model.trim() : '';
    if (!provider) {
      engine.setMemoryReflectionConfig({});
      engine.setReflectionLlmCaller(undefined, undefined);
      return;
    }
    if (model && provider !== 'antigravity') {
      const reflectionConfig = { provider, model };
      let resolvedBaseUrl: string | undefined;
      try {
        resolvedBaseUrl = resolveReflectionBaseUrl(reflectionConfig.provider, dbService);
      } catch (err) {
        console.warn('[DB Route] Ignored unsafe reflection model baseURL:', err);
        return;
      }
      engine.setMemoryReflectionConfig(reflectionConfig);
      engine.setReflectionLlmCaller(
        createReflectionLlmCallerFromConfig(
          reflectionConfig,
          dbService,
          workspaceRoot,
          () => engine.isLocalOnlyMode(),
        ),
        resolvedBaseUrl,
      );
    }
  } catch (err) {
    console.warn('[DB Route] Failed to parse memory_reflection_config from database:', err);
  }
}

function validateFolderPathInRecord(
  folder: unknown,
  ctx: { workspaceRoot: string; configuredAllowedRoots?: string[] },
): void {
  if (folder && typeof folder === 'object' && 'path' in folder) {
    const record = folder as { path?: unknown };
    if (typeof record.path === 'string' && record.path.trim()) {
      record.path = assertValidFolderPath(record.path.trim(), {
        defaultWorkspaceRoot: ctx.workspaceRoot,
        configuredAllowedRoots: ctx.configuredAllowedRoots,
      });
    }
  }
}

function sanitizeSensitiveSettings(
  rawSettings: Record<string, string>,
  ctx: ServerContext,
  locale: AppLocale,
): { ok: true; settings: Record<string, string> } | { ok: false; error: string } {
  const sanitized: Record<string, string> = { ...rawSettings };

  if (sanitized[SANDBOX_SETTINGS_KEY] !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(sanitized[SANDBOX_SETTINGS_KEY]));
    } catch {
      return { ok: false, error: st(locale, 'http.invalidJsonBody') };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: st(locale, 'http.bodyMustBeJsonObject') };
    }
    const {
      binaryPath: _ignoredBinaryPath,
      blockedLocalhostPorts: _ignoredBlockedPorts,
      ...withoutBinaryPath
    } = parsed as Record<string, unknown>;
    const checked = validateAndNormalizeSandboxPayload(
      withoutBinaryPath,
      ctx.engine.getOsSandboxConfig(),
      locale,
    );
    if (!checked.ok) {
      return checked;
    }
    const {
      binaryPath: _ignoredOut,
      blockedLocalhostPorts: _ignoredOutPorts,
      ...persistedSandbox
    } = checked.config;
    sanitized[SANDBOX_SETTINGS_KEY] = JSON.stringify(persistedSandbox);
  }

  if (sanitized[HOOKS_SETTINGS_KEY] !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(sanitized[HOOKS_SETTINGS_KEY]));
    } catch {
      return { ok: false, error: st(locale, 'http.invalidJsonBody') };
    }
    const checked = validateAndNormalizeHooksPayload(
      parsed,
      ctx.engine.getUserHooksConfig(),
      locale,
    );
    if (!checked.ok) {
      return checked;
    }
    sanitized[HOOKS_SETTINGS_KEY] = JSON.stringify(checked.config);
  }

  if (sanitized[DECISION_SETTINGS_KEY] !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(sanitized[DECISION_SETTINGS_KEY]));
    } catch {
      return { ok: false, error: st(locale, 'http.invalidJsonBody') };
    }
    const checked = validateStoredDecisionSettingsPayload(
      parsed,
      readStoredDecisionConfig(ctx.dbService),
      locale,
    );
    if (!checked.ok) {
      return checked;
    }
    sanitized[DECISION_SETTINGS_KEY] = JSON.stringify(checked.config);
  }

  if (sanitized[MEMORY_EMBEDDING_SETTINGS_KEY] !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(sanitized[MEMORY_EMBEDDING_SETTINGS_KEY]));
    } catch {
      return { ok: false, error: st(locale, 'http.invalidJsonBody') };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: st(locale, 'memories.embeddingMustBeObject') };
    }
    const rec = parsed as Record<string, unknown>;
    if (typeof rec.enabled !== 'boolean') {
      return { ok: false, error: st(locale, 'memories.embeddingEnabledBoolean') };
    }
    if (typeof rec.provider !== 'string' || !VALID_EMBEDDING_PROVIDERS.has(rec.provider)) {
      return { ok: false, error: st(locale, 'memories.invalidEmbeddingProvider') };
    }
    if (typeof rec.baseURL !== 'string') {
      return { ok: false, error: st(locale, 'memories.embeddingBaseUrlString') };
    }
    const trimmedBaseURL = rec.baseURL.trim();
    if (trimmedBaseURL) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(trimmedBaseURL);
      } catch {
        return { ok: false, error: st(locale, 'memories.embeddingBaseUrlInvalid') };
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return { ok: false, error: st(locale, 'memories.embeddingBaseUrlProtocol') };
      }
      if (isUnsafeMetadataHost(parsedUrl.hostname)) {
        return { ok: false, error: st(locale, 'memories.embeddingBaseUrlUnsafe') };
      }
    } else if (rec.enabled) {
      return { ok: false, error: st(locale, 'memories.embeddingBaseUrlRequired') };
    }
    if (typeof rec.model !== 'string') {
      return { ok: false, error: st(locale, 'memories.embeddingModelString') };
    }
    const trimmedModel = rec.model.trim();
    if (rec.enabled && !trimmedModel) {
      return { ok: false, error: st(locale, 'memories.embeddingModelRequired') };
    }
    sanitized[MEMORY_EMBEDDING_SETTINGS_KEY] = JSON.stringify({
      enabled: rec.enabled,
      provider: rec.provider,
      baseURL: trimmedBaseURL,
      model: trimmedModel,
    });
  }

  if (sanitized[MEMORY_REFLECTION_SETTINGS_KEY] !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(sanitized[MEMORY_REFLECTION_SETTINGS_KEY]));
    } catch {
      return { ok: false, error: st(locale, 'http.invalidJsonBody') };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: st(locale, 'memories.reflectionModelObject') };
    }
    const rec = parsed as Record<string, unknown>;
    if (rec.provider !== undefined && typeof rec.provider !== 'string') {
      return { ok: false, error: st(locale, 'memories.reflectionProviderString') };
    }
    if (rec.model !== undefined && typeof rec.model !== 'string') {
      return { ok: false, error: st(locale, 'memories.reflectionModelString') };
    }
    const provider = typeof rec.provider === 'string' ? rec.provider.trim() : '';
    const model = typeof rec.model === 'string' ? rec.model.trim() : '';
    if (provider === 'antigravity') {
      return { ok: false, error: st(locale, 'memories.reflectionAntigravityUnsupported') };
    }
    if (provider && !model) {
      return { ok: false, error: st(locale, 'memories.reflectionModelRequired') };
    }
    sanitized[MEMORY_REFLECTION_SETTINGS_KEY] = JSON.stringify(
      provider ? { provider, model } : {},
    );
  }

  return { ok: true, settings: sanitized };
}

function syncSettingsToEngine(
  changedSettings: Record<string, string>,
  ctx: ServerContext,
): void {
  if (changedSettings.local_only_mode !== undefined) {
    ctx.engine.setLocalOnlyMode(String(changedSettings.local_only_mode) === 'true');
  }

  if (changedSettings[SANDBOX_SETTINGS_KEY] !== undefined) {
    syncSandboxConfigFromDb(ctx.dbService, ctx.engine);
  }

  if (changedSettings[HOOKS_SETTINGS_KEY] !== undefined) {
    syncHooksConfigFromDb(ctx.dbService, ctx.engine);
  }

  if (changedSettings[DECISION_SETTINGS_KEY] !== undefined) {
    syncDecisionConfigFromDb(ctx.dbService, ctx.engine);
  }

  for (const [key, val] of Object.entries(changedSettings)) {
    if (key.startsWith('plugin_enabled_')) {
      const pluginId = key.slice('plugin_enabled_'.length);
      if (ctx.engine.getPluginManager().hasPlugin(pluginId)) {
        ctx.engine.setPluginEnabled(pluginId, String(val) === 'true');
      }
    }
  }

  const nextMemoryMode = changedSettings.memory_learning_mode;
  if (
    nextMemoryMode === 'manual' ||
    nextMemoryMode === 'light' ||
    nextMemoryMode === 'auto'
  ) {
    ctx.engine.setMemoryLearningMode(nextMemoryMode as MemoryLearningMode);
  }

  if (changedSettings[MEMORY_EMBEDDING_SETTINGS_KEY] !== undefined) {
    syncMemoryEmbeddingConfigFromDb(ctx.dbService, ctx.engine);
  }

  if (changedSettings[MEMORY_REFLECTION_SETTINGS_KEY] !== undefined) {
    syncMemoryReflectionConfigFromDb(ctx.dbService, ctx.engine, ctx.workspaceRoot);
  }

  const hasEndpointChange = Object.keys(changedSettings).some(
    (key) =>
      key.startsWith('base_url_') ||
      key === 'custom_base_url' ||
      key === 'custom_providers',
  );
  if (hasEndpointChange && changedSettings[MEMORY_REFLECTION_SETTINGS_KEY] === undefined) {
    const cfg = ctx.engine.getMemoryReflectionConfig();
    if (cfg?.provider && cfg?.model && cfg.provider !== 'antigravity') {
      let resolvedBaseUrl: string | undefined;
      try {
        resolvedBaseUrl = resolveReflectionBaseUrl(cfg.provider, ctx.dbService);
        ctx.engine.setReflectionLlmCaller(
          createReflectionLlmCallerFromConfig(
            cfg,
            ctx.dbService,
            ctx.workspaceRoot,
            () => ctx.engine.isLocalOnlyMode(),
          ),
          resolvedBaseUrl ?? '',
        );
      } catch (err) {
        console.warn('[DB Route] Skipped unsafe reflection baseURL update:', err);
        ctx.engine.setReflectionLlmCaller(undefined, undefined);
      }
    }
  }

  // Hot-reload MCP configuration if mcp_enabled or mcp_config changed
  if (
    changedSettings.mcp_enabled !== undefined ||
    changedSettings.mcp_config !== undefined
  ) {
    const effectiveEnabled =
      (changedSettings.mcp_enabled !== undefined
        ? changedSettings.mcp_enabled
        : ctx.dbService.getSetting('mcp_enabled')) === 'true';

    const rawConfig =
      changedSettings.mcp_config !== undefined
        ? changedSettings.mcp_config
        : ctx.dbService.getSetting('mcp_config');

    let mcpServers = {};
    if (rawConfig) {
      try {
        const parsed = JSON.parse(rawConfig);
        if (parsed && typeof parsed === 'object') {
          mcpServers = parsed.mcpServers || parsed;
        }
      } catch (e) {
        console.warn('[DB Route] Failed to parse mcp_config for hot-reload:', e);
      }
    }

    ctx.engine
      .updateMcpServers({
        mcpEnabled: effectiveEnabled,
        mcpServers,
        workspaceRoot: ctx.workspaceRoot,
      })
      .catch((err) => {
        console.error('[DB Route] Failed to hot-reload MCP servers:', err);
      });
  }
}

export function registerDbRoutes(router: Router): void {
  // --- SQLite Database REST Endpoints ---

  // 1. Initial full state (folders, sessions with messages, settings)
  router.get('/api/db/init', ({ res, ctx, locale }) => {
    try {
      const state = ctx.dbService.getInitialState();
      sendJsonResponse(res, 200, state);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // 2. Sessions list
  router.get('/api/db/sessions', ({ res, url, ctx, locale }) => {
    try {
      const includeMessages = url.searchParams.get('includeMessages') === 'true';
      const sessions = ctx.dbService.getSessions({ includeMessages });
      sendJsonResponse(res, 200, { sessions });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // 3. Save/update session(s)
  router.post('/api/db/sessions', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody<ChatSession | ChatSession[]>(req, ctx.readBodyOpts);
      if (Array.isArray(body)) {
        ctx.dbService.saveSessions(body);
      } else if (body && typeof body === 'object' && 'id' in body && body.id) {
        ctx.dbService.saveSession(body, true);
      }
      sendJsonResponse(res, 200, { success: true });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // 4. Save or append messages to session
  router.post('/api/db/sessions/:id/messages', async ({ req, res, params, ctx, locale }) => {
    try {
      const sessionId = params.id;
      const body = await readJsonBody<ChatMessage | ChatMessage[]>(req, ctx.readBodyOpts);
      if (Array.isArray(body)) {
        ctx.dbService.saveMessages(sessionId, body);
      } else if (body && typeof body === 'object' && 'id' in body && body.id) {
        ctx.dbService.appendMessage(sessionId, body);
      }
      sendJsonResponse(res, 200, { success: true });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // 5. Clear messages for session
  router.delete('/api/db/sessions/:id/messages', ({ res, params, ctx, locale }) => {
    try {
      const sessionId = params.id;
      ctx.dbService.clearSessionMessages(sessionId);
      sendJsonResponse(res, 200, { success: true });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // 6. Single session details (with messages)
  router.get('/api/db/sessions/:id', ({ res, params, ctx, locale }) => {
    try {
      const sessionId = params.id;
      const session = ctx.dbService.getSession(sessionId);
      if (session) {
        sendJsonResponse(res, 200, session);
      } else {
        sendJsonResponse(res, 404, { error: st(locale, 'db.sessionNotFound') });
      }
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // 7. Delete session
  router.delete('/api/db/sessions/:id', async ({ res, params, ctx, locale }) => {
    try {
      const sessionId = params.id;
      ctx.dbService.deleteSession(sessionId);
      await ctx.engine.deleteSessionGitArtifacts(sessionId);
      ctx.wsHandler?.removeSessionWorkspaceRoot(sessionId);
      sendJsonResponse(res, 200, { success: true });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // 8. Folders list
  router.get('/api/db/folders', ({ res, ctx, locale }) => {
    try {
      const folders = ctx.dbService.getFolders();
      sendJsonResponse(res, 200, { folders });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // 9. Save folder(s)
  router.post('/api/db/folders', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody<WorkspaceFolder | WorkspaceFolder[]>(req, ctx.readBodyOpts);
      if (Array.isArray(body)) {
        for (const folder of body) {
          validateFolderPathInRecord(folder, ctx);
        }
        ctx.dbService.saveFolders(body);
      } else if (body && typeof body === 'object' && 'id' in body && body.id) {
        validateFolderPathInRecord(body, ctx);
        ctx.dbService.saveFolder(body);
      }
      sendJsonResponse(res, 200, { success: true });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // 10. Delete folder
  router.delete('/api/db/folders/:id', ({ res, params, ctx, locale }) => {
    try {
      const folderId = params.id;
      const existingFolder = ctx.dbService.getFolders().find((f) => f.id === folderId);
      ctx.dbService.deleteFolder(folderId);
      if (existingFolder?.path) {
        const resolvedPath = path.resolve(existingFolder.path);
        ctx.approvedWorkspaceRoots.delete(resolvedPath);
      }
      ctx.wsHandler?.pruneRevokedWorkspaceRoots();
      sendJsonResponse(res, 200, { success: true });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // 11. Settings get & set
  router.get('/api/db/settings', ({ res, ctx, locale }) => {
    try {
      const settings = ctx.dbService.getSettings();
      sendJsonResponse(res, 200, { settings });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  router.post('/api/db/settings', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody<Record<string, string>>(req, ctx.readBodyOpts);
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        const validatedSettings = sanitizeSensitiveSettings(body, ctx, locale);
        if (!validatedSettings.ok) {
          sendJsonResponse(res, 400, { error: validatedSettings.error });
          return;
        }
        const safeSettings = validatedSettings.settings;
        ctx.dbService.saveSettings(safeSettings);
        syncSettingsToEngine(safeSettings, ctx);
      }
      sendJsonResponse(res, 200, { success: true });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // 12. Legacy Data Import (e.g. from localStorage)
  router.post('/api/db/import', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody<{
        folders?: WorkspaceFolder[];
        sessions?: ChatSession[];
        settings?: Record<string, string>;
      }>(req, ctx.readBodyOpts);
      if (Array.isArray(body?.folders)) {
        for (const folder of body.folders) {
          validateFolderPathInRecord(folder, ctx);
        }
      }
      let safeImport = body || {};
      if (safeImport.settings && typeof safeImport.settings === 'object' && !Array.isArray(safeImport.settings)) {
        const validatedSettings = sanitizeSensitiveSettings(safeImport.settings, ctx, locale);
        if (!validatedSettings.ok) {
          sendJsonResponse(res, 400, { error: validatedSettings.error });
          return;
        }
        safeImport = {
          ...safeImport,
          settings: validatedSettings.settings,
        };
      }
      const result = ctx.dbService.importLegacyData(safeImport);
      if (safeImport.settings) {
        syncSettingsToEngine(safeImport.settings, ctx);
      }
      sendJsonResponse(res, 200, { success: true, ...result });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });
}
