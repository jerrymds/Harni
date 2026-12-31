import * as http from 'node:http';
import * as path from 'node:path';
import * as os from 'node:os';
import { WebSocketServer } from 'ws';
import {
  AgentCoreEngine,
  AutomationService,
  MemoryService,
  SqliteAutomationStore,
  SqliteMemoryStore,
  defaultMaskSecret,
  getDefaultDaemonStateFilePath,
  type AutomationCredentialResolver,
  type AutomationSecretVault,
} from '@harni/agent-core';
import type { MemoryLearningMode } from '@harni/types';
import type { AppInstance, ReadBodyOptions, ServerConfig, ServerContext } from './types/server.js';
import { FSService } from './services/fsService.js';
import { PTYService } from './services/ptyService.js';
import { DBService } from './services/dbService.js';
import { McpOAuthService } from './services/mcpOAuthService.js';
import { WebSocketHandler } from './ws/wsHandler.js';
import {
  extractAuthTokenFromRequest,
  isAllowedOrigin,
  isLoopbackBindHost,
  isTrustedLoopbackHostHeader,
  timingSafeCompare,
  validateHostBindingSecurity,
} from './utils/security.js';
import { DEFAULT_MAX_BODY_SIZE } from './utils/http.js';
import { parseAllowedWorkspaceRootsEnv } from './utils/workspaceSecurity.js';
import { Router } from './routes/router.js';
import { sendJsonResponse } from './utils/http.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerWorkspaceRoutes } from './routes/workspace.js';
import { registerModelRoutes } from './routes/models.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerCredentialsRoutes } from './routes/credentials.js';
import { registerSkillsRoutes } from './routes/skills.js';
import { registerMcpRoutes } from './routes/mcp.js';
import {
  registerDbRoutes,
  syncMemoryEmbeddingConfigFromDb,
  syncMemoryReflectionConfigFromDb,
} from './routes/db.js';
import { registerCheckpointRoutes } from './routes/checkpoint.js';
import { registerPluginsRoutes } from './routes/plugins.js';
import { registerMemoriesRoutes } from './routes/memories.js';
import { registerDecisionRoutes, syncDecisionConfigFromDb } from './routes/decision.js';
import { registerSandboxRoutes, syncSandboxConfigFromDb } from './routes/sandbox.js';
import { registerHooksRoutes, syncHooksConfigFromDb } from './routes/hooks.js';
import { registerSwarmRoutes } from './routes/swarm.js';
import { registerAutomationsRoutes } from './routes/automations.js';
import { createReflectionLlmCallerFromConfig, resolveReflectionBaseUrl } from './services/reflectionLlmService.js';
import { AnthropicAuthPage } from './services/anthropicAuthPage.js';
import type { McpServerConfig } from '@harni/agent-core';
import { AntigravityQuotaService } from './services/antigravityQuotaService.js';
import { StaticFileService } from './services/staticFileService.js';
import { OpenAIAuthPage } from './services/openaiAuthPage.js';
import { resolveRequestLocale, st } from './i18n/index.js';

export function createApp(config: ServerConfig = {}): AppInstance {
  const port = config.port ?? parseInt(process.env.PORT || '3001', 10);
  const host = config.host ?? process.env.HOST ?? '127.0.0.1';
  const isLoopbackBinding = isLoopbackBindHost(host);
  const authToken =
    config.authToken ||
    process.env.AUTH_TOKEN ||
    process.env.HARNI_AUTH_TOKEN ||
    process.env.SERVER_API_KEY ||
    undefined;
  const maxBodySize =
    config.maxBodySize ??
    (process.env.MAX_BODY_SIZE ? parseInt(process.env.MAX_BODY_SIZE, 10) : DEFAULT_MAX_BODY_SIZE);
  const readBodyOpts: ReadBodyOptions = { maxBodySize };
  const allowInsecureRemote = process.env.ALLOW_INSECURE_REMOTE_ACCESS === 'true';

  validateHostBindingSecurity(host, authToken, allowInsecureRemote);

  const workspaceRoot = path.resolve(
    config.workspaceRoot || process.env.WORKSPACE_ROOT || process.cwd(),
  );
  const configuredAllowedRoots = (
    config.allowedWorkspaceRoots ?? parseAllowedWorkspaceRootsEnv(process.env.HARNI_ALLOWED_WORKSPACE_ROOTS)
  ).map((r) => path.resolve(r));
  const approvedWorkspaceRoots = new Set<string>();

  const fsService = new FSService(workspaceRoot);
  const ptyService = new PTYService({ workspaceRoot });
  const dbService = new DBService({
    dbPath: config.dbPath || process.env.HARNI_DB_PATH,
  });
  const mcpOAuthService = new McpOAuthService(dbService);

  const mcpEnabledSetting = dbService.getSetting('mcp_enabled');
  const mcpConfigSetting = dbService.getSetting('mcp_config');
  const mcpEnabled = mcpEnabledSetting === 'true';
  let mcpServers: Record<string, McpServerConfig> = {};
  if (mcpConfigSetting) {
    try {
      const parsed = JSON.parse(mcpConfigSetting);
      if (parsed && typeof parsed === 'object') {
        mcpServers = parsed.mcpServers || parsed;
      }
    } catch (e) {
      console.warn('[Server] Failed to parse mcp_config from database:', e);
    }
  }

  const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);

  const savedSettings = dbService.getSettings();
  const savedMemoryMode = savedSettings['memory_learning_mode'];
  const memoryLearningMode: MemoryLearningMode =
    savedMemoryMode === 'manual' || savedMemoryMode === 'light' || savedMemoryMode === 'auto'
      ? savedMemoryMode
      : isTestEnv
        ? 'light'
        : 'auto';

  const experienceStorageDir =
    config.experienceStorageDir ||
    process.env.HARNI_EXPERIENCE_DIR ||
    path.join(os.homedir(), '.harni', 'experiences');
  const memoryStore = new SqliteMemoryStore({ db: dbService.getDatabase() });
  const memoryService = new MemoryService(memoryStore);

  const engine = new AgentCoreEngine({
    workspaceRoot,
    defaultProvider: config.defaultProvider || 'anthropic',
    defaultModel: config.defaultModel,
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    mcpEnabled,
    mcpServers,
    mcpOAuthTokenProvider: mcpOAuthService.createTokenProvider(),
    experienceLearningEnabled: config.experienceLearningEnabled ?? !isTestEnv,
    experienceStorageDir,
    memoryService,
    memoryLearningMode,
    executeTerminalCommand: async (cmd, cwd, onData) => {
      return await ptyService.executeCommand(cmd, cwd, onData);
    },
  });

  engine.getSwarmBoardService().setPersistenceAdapter(dbService);
  engine.setDecisionStatsPersistenceAdapter(dbService);
  engine.setSessionUsagePersistenceAdapter(dbService);
  mcpOAuthService.setLocalOnlyModeGetter(() => engine.isLocalOnlyMode());
  if (port > 0) {
    engine.setSandboxBlockedLocalhostPorts([port]);
  }
  if (savedSettings['local_only_mode'] === 'true') {
    engine.setLocalOnlyMode(true);
  }
  engine.setQuotaProvider(async () => {
    try {
      return await AntigravityQuotaService.getInstance().getQuota(false);
    } catch {
      return null;
    }
  });

  void memoryService
    .importLegacyExperiences(experienceStorageDir, workspaceRoot)
    .catch((err) => {
      console.warn('[Server] Failed to import legacy experiences:', err);
    });

  syncMemoryEmbeddingConfigFromDb(dbService, engine);
  syncMemoryReflectionConfigFromDb(dbService, engine, workspaceRoot);

  syncDecisionConfigFromDb(dbService, engine);
  syncSandboxConfigFromDb(dbService, engine);
  syncHooksConfigFromDb(dbService, engine);

  for (const [key, val] of Object.entries(savedSettings)) {
    if (key.startsWith('plugin_enabled_')) {
      const pluginId = key.slice('plugin_enabled_'.length);
      if (engine.getPluginManager().hasPlugin(pluginId)) {
        engine.setPluginEnabled(pluginId, val === 'true');
      }
    }
  }

  if (mcpEnabled && Object.keys(mcpServers).length > 0) {
    engine.initializeMcp().then((res) => {
      console.log(`[MCP] Initialized: ${res.connected.length} connected, ${res.failed.length} failed`);
      if (res.failed.length > 0) {
        for (const f of res.failed) {
          console.warn(`[MCP] Failed to connect server '${f.name}': ${f.error}`);
        }
      }
    }).catch((err) => {
      console.error('[MCP] Failed to initialize MCP servers:', err);
    });
  }

  const wsHandler = new WebSocketHandler(engine, fsService, ptyService, dbService, workspaceRoot, {
    approvedWorkspaceRoots,
    configuredAllowedRoots,
  });

  const automationStore = new SqliteAutomationStore({
    db: dbService.getDatabase(),
    globalExportPath: config.automationGlobalExportPath,
  });
  const defaultAutomationCredentialResolver: AutomationCredentialResolver = async (automation) => {
    const provider = automation.provider || config.defaultProvider || 'anthropic';
    const localOnly = engine.isLocalOnlyMode();
    let apiKey = dbService.getApiKey(provider, { oauthFallback: false }) || config.apiKey || undefined;
    let baseURL = resolveReflectionBaseUrl(provider, dbService) ?? config.baseURL;
    let anthropicOAuth = false;
    let openaiOAuth = false;
    let openaiAccountId: string | undefined;

    if (!localOnly && provider === 'anthropic' && !apiKey) {
      try {
        const session = await AnthropicAuthPage.ensureSession(dbService);
        if (session) {
          apiKey = session.accessToken;
          anthropicOAuth = true;
          baseURL = undefined;
        }
      } catch {
        // Ignore unavailable OAuth session
      }
    }
    if (!localOnly && provider === 'openai' && !apiKey) {
      try {
        const session = await OpenAIAuthPage.ensureSession(dbService);
        if (session) {
          apiKey = session.accessToken;
          openaiAccountId = session.accountId;
          openaiOAuth = true;
          baseURL = undefined;
        }
      } catch {
        // Ignore unavailable OAuth session
      }
    }
    return {
      provider,
      model: automation.model,
      apiKey,
      baseURL,
      anthropicOAuth,
      openaiOAuth,
      openaiAccountId,
    };
  };

  const defaultPromptGenerator =
    config.automationPromptGenerator ??
    (async (params) => {
      const reflectionCfg = engine.getMemoryReflectionConfig();
      const caller = createReflectionLlmCallerFromConfig(
        reflectionCfg,
        dbService,
        params.workspaceRoot,
        () => engine.isLocalOnlyMode(),
      );
      if (!caller) {
        return '';
      }
      return caller(
        [
          `Create a crisp, self-contained automation prompt for the following task:`,
          `Name: ${params.name}`,
          `Schedule: ${params.cronExpression} (${params.timezone})`,
          `Execution kind: ${params.executionKind}`,
          `Workspace: ${params.workspaceRoot}`,
          `User request: ${params.userInput}`,
          `Return ONLY the self-contained prompt text that will be executed verbatim on each run.`,
        ].join('\n'),
        'You write concise, safe, self-contained prompts for scheduled coding/review automations. Never instruct reading .env or secrets.',
      );
    });

  const automationSecretVault: AutomationSecretVault = {
    getSecret: (key) => dbService.getAutomationSecret(key),
    setSecret: (key, value) => dbService.setAutomationSecret(key, value),
    deleteSecret: (key) => dbService.deleteAutomationSecret(key),
    maskSecret: (value) => defaultMaskSecret(value),
  };

  const AGENT_BOARD_ENDPOINT_SETTING_KEY = 'automation_agent_board_endpoint';
  const automationService = new AutomationService({
    engine,
    store: automationStore,
    credentialResolver: config.automationCredentialResolver ?? defaultAutomationCredentialResolver,
    promptGenerator: defaultPromptGenerator,
    jitterFn: config.automationJitterFn,
    nowFn: config.automationNowFn,
    secretVault: automationSecretVault,
    localOnlyModeGetter: () => engine.isLocalOnlyMode(),
    webhookFetch: config.automationWebhookFetch,
    webhookRetryBaseDelayMs: config.automationWebhookRetryBaseDelayMs,
    getDefaultAgentBoardEndpoint: () => dbService.getSetting(AGENT_BOARD_ENDPOINT_SETTING_KEY),
    setDefaultAgentBoardEndpoint: (endpointUrl) => {
      dbService.setSetting(AGENT_BOARD_ENDPOINT_SETTING_KEY, endpointUrl ?? '');
    },
    agentBoardFetch: config.automationAgentBoardFetch,
    agentBoardDispatcher: config.automationAgentBoardDispatcher,
    executeTerminalCommand: async (cmd, cwd, onData) => ptyService.executeCommand(cmd, cwd, onData),
  });
  automationService.on('automation:updated', (payload) => {
    wsHandler.broadcastEvent('automation:updated', payload);
  });
  automationService.on('automation:deleted', (payload) => {
    wsHandler.broadcastEvent('automation:deleted', payload);
  });
  automationService.on('automation:run:started', (payload) => {
    wsHandler.broadcastEvent('automation:run:started', payload);
  });
  automationService.on('automation:run:completed', (payload) => {
    wsHandler.broadcastEvent('automation:run:completed', payload);
  });
  automationService.on('automation:notification', (payload) => {
    wsHandler.broadcastEvent('automation:notification', payload);
  });
  automationService.on('automation:trigger:event', (payload) => {
    wsHandler.broadcastEvent('automation:trigger:event', payload);
  });
  wsHandler.setAutomationService(automationService);
  automationService.initialize();

  const serverContext: ServerContext = {
    workspaceRoot,
    approvedWorkspaceRoots,
    configuredAllowedRoots,
    authToken,
    isLoopbackBinding,
    maxBodySize,
    readBodyOpts,
    engine,
    fsService,
    ptyService,
    dbService,
    mcpOAuthService,
    automationService,
    automationDaemonStatePath: config.automationDaemonStatePath ?? getDefaultDaemonStateFilePath(),
    wsHandler,
  };

  const router = new Router();
  registerHealthRoutes(router);
  registerWorkspaceRoutes(router);
  registerModelRoutes(router);
  registerAuthRoutes(router);
  registerCredentialsRoutes(router);
  registerSkillsRoutes(router);
  registerMcpRoutes(router);
  registerDbRoutes(router);
  registerCheckpointRoutes(router);
  registerPluginsRoutes(router);
  registerMemoriesRoutes(router);
  registerDecisionRoutes(router);
  registerSandboxRoutes(router);
  registerHooksRoutes(router);
  registerSwarmRoutes(router);
  registerAutomationsRoutes(router);

  const staticService = process.env.HARNI_STATIC_DIR
    ? new StaticFileService(process.env.HARNI_STATIC_DIR)
    : null;

  const server = http.createServer(async (req, res) => {
    try {
      const matched = await router.handle(req, res, serverContext, async () => {
        if (staticService) {
          return staticService.handle(req, res);
        }
        const reqLocale = resolveRequestLocale(req, null, dbService);
        sendJsonResponse(res, 404, { error: st(reqLocale, 'http.notFound') });
        return true;
      });
      if (!matched && !res.headersSent && !res.writableEnded) {
        const reqLocale = resolveRequestLocale(req, null, dbService);
        sendJsonResponse(res, 404, { error: st(reqLocale, 'http.notFound') });
      }
    } catch (err: unknown) {
      console.error('[Server] Unhandled HTTP request error:', err);
      if (!res.headersSent && !res.writableEnded) {
        const reqLocale = resolveRequestLocale(req, null, dbService);
        sendJsonResponse(res, 500, { error: st(reqLocale, 'http.internalServerError') });
      }
    }
  });

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: maxBodySize,
    verifyClient: (info, callback) => {
      const req = info.req;
      if (isLoopbackBinding && !isTrustedLoopbackHostHeader(req.headers.host)) {
        console.warn(
          `[WS Security] WebSocket connection rejected due to untrusted Host '${req.headers.host || ''}' from ${req.socket.remoteAddress || 'unknown'}`,
        );
        callback(false, 403, 'Forbidden: Invalid Host header');
        return;
      }

      const origin = req.headers.origin;
      if (
        origin !== undefined &&
        !isAllowedOrigin(origin, req.headers.host, { isLoopbackBinding })
      ) {
        console.warn(
          `[WS Security] WebSocket connection rejected due to disallowed Origin '${origin}' from ${req.socket.remoteAddress || 'unknown'}`,
        );
        callback(false, 403, 'Forbidden: Origin not allowed');
        return;
      }

      if (!authToken) {
        callback(true);
        return;
      }
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const token = extractAuthTokenFromRequest(req, url);

      if (token && timingSafeCompare(token, authToken)) {
        callback(true);
      } else {
        console.warn(
          `[WS Security] Unauthorized WebSocket connection attempt rejected from ${req.socket.remoteAddress || 'unknown'}`,
        );
        callback(false, 401, 'Unauthorized: Missing or invalid authentication token');
      }
    },
  });

  wss.on('connection', (ws, req) => {
    wsHandler.handleConnection(ws, req);
  });

  const start = async (): Promise<number> => {
    return new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        const actualPort = typeof addr === 'object' && addr !== null ? addr.port : port;
        if (actualPort > 0) {
          engine.setSandboxBlockedLocalhostPorts([actualPort]);
        }
        console.log(`⚡ Harni server listening on http://${host}:${actualPort} (WS path: /ws)`);
        console.log(`📁 Workspace Root: ${workspaceRoot}`);
        console.log(`💾 SQLite Database: ${dbService.getPath()}`);
        resolve(actualPort);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
  };

  const stop = async (): Promise<void> => {
    OpenAIAuthPage.closeCallbackServer();
    automationService.dispose();
    await engine.dispose();
    await fsService.close();
    return new Promise((resolve) => {
      ptyService.close();
      dbService.close();
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {}
      }
      wss.close(() => {
        server.close(() => {
          resolve();
        });
      });
    });
  };

  return {
    server,
    wss,
    engine,
    fsService,
    ptyService,
    dbService,
    automationService,
    wsHandler,
    port,
    start,
    stop,
  };
}

export * from './types/server.js';
export * from './utils/security.js';
export * from './utils/http.js';
export * from './routes/router.js';
