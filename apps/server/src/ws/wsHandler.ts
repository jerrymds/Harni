import type { WebSocket } from 'ws';
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import {
  type AgentCoreEngine,
  type AutomationService,
  composeAntigravityModel,
  isPathWithinRoot,
} from '@harni/agent-core';
import {
  isSupportedLocale,
  isUnsafeMetadataHost,
  normalizeAgentMode,
  normalizeLocale,
  stripTrailingChars,
  type AppLocale,
  type ClientMessage,
  type ServerMessage,
  type ServerToClientEvents,
  type SubagentModelTier,
} from '@harni/types';
import { st } from '../i18n/index.js';
import type { FSService } from '../services/fsService.js';
import type { PTYService } from '../services/ptyService.js';
import type { DBService } from '../services/dbService.js';
import { AnthropicAuthPage } from '../services/anthropicAuthPage.js';
import { OpenAIAuthPage } from '../services/openaiAuthPage.js';
import { assertSafeProviderBaseUrl } from '../services/modelService.js';
import {
  getAllowedWorkspaceRoots as collectAllowedWorkspaceRoots,
  isFilesystemRoot,
  resolveAuthorizedWorkspaceRoot,
} from '../utils/workspaceSecurity.js';

const MAX_SESSION_WORKSPACE_ROOTS = 200;
const MIN_TERMINAL_DIM = 1;
const MAX_TERMINAL_DIM = 500;

function parseTerminalDimension(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return null;
  }
  const intVal = Math.floor(raw);
  if (intVal < MIN_TERMINAL_DIM || intVal > MAX_TERMINAL_DIM) {
    return null;
  }
  return intVal;
}

const ALLOWED_SUBAGENT_TIERS: ReadonlyArray<SubagentModelTier> = ['fast', 'reasoning', 'inherit'];

const ALLOWED_SHELL_BASENAMES = new Set<string>([
  'powershell.exe',
  'powershell',
  'pwsh.exe',
  'pwsh',
  'cmd.exe',
  'cmd',
  'bash',
  'bash.exe',
  'zsh',
  'sh',
  'fish',
]);

const ALLOWED_UNIX_SHELL_PATHS = new Set<string>([
  '/bin/bash',
  '/usr/bin/bash',
  '/bin/sh',
  '/usr/bin/sh',
  '/bin/zsh',
  '/usr/bin/zsh',
  '/usr/local/bin/bash',
  '/usr/local/bin/zsh',
  '/usr/local/bin/fish',
  '/usr/bin/fish',
  '/opt/homebrew/bin/bash',
  '/opt/homebrew/bin/zsh',
  '/opt/homebrew/bin/fish',
]);

const SWARM_SLASH_REGEX = /^\/swarm(?:\s+([\s\S]*))?$/i;
const AUTOMATION_SLASH_REGEX = /^\/automation(?:\s+([\s\S]*))?$/i;

const SWARM_COORDINATOR_DIRECTIVE = [
  '[SWARM COORDINATOR MODE]',
  'Activate Swarm multi-agent coordination directly using the `swarm` and `swarm_wait` tools:',
  '1. Initialize the swarm board with `swarm({ action: "title", title })` and `swarm({ action: "plan", plan })`.',
  '2. Create topic channels as needed and spawn specialized workers via `swarm({ action: "add", name, brief, workspace, channels })` (prefer `workspace: "share"` or `"branch"` for parallel edits).',
  '3. Coordinate via `@name`, `@prefix`, `@#channel`, or `@all` mentions, sleep with `swarm_wait` when waiting on peers, switch models on `[quota]` alerts, and post `[done]` (without `@mentions`) when finished.',
].join('\n');

function sanitizeModelTierMap(
  raw: unknown,
): Partial<Record<SubagentModelTier, string>> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  const sanitized: Partial<Record<SubagentModelTier, string>> = {};
  for (const tier of ALLOWED_SUBAGENT_TIERS) {
    const value = record[tier];
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        sanitized[tier] = trimmed;
      }
    }
  }
  return sanitized;
}

export class WebSocketHandler {
  private static loggedLegacyDirectModeWarning = false;
  private clients = new Set<WebSocket>();
  private clientLocales = new Map<WebSocket, AppLocale>();
  private clientWorkspaceRoots = new Map<WebSocket, string>();
  private sessionWorkspaceRoots = new Map<string, string>();
  private sessionSubscribers = new Map<string, Set<WebSocket>>();
  private clientSubscriptions = new Map<WebSocket, Set<string>>();
  private terminalSubscribers = new Map<string, Set<WebSocket>>();
  private defaultWorkspaceRoot: string;
  private approvedWorkspaceRoots: Set<string>;
  private configuredAllowedRoots: string[];
  private engine: AgentCoreEngine;
  private fsService: FSService;
  private ptyService: PTYService;
  private dbService?: DBService;
  private automationService?: AutomationService;

  constructor(
    engine: AgentCoreEngine,
    fsService: FSService,
    ptyService: PTYService,
    dbService?: DBService,
    defaultWorkspaceRoot?: string,
    options?: {
      approvedWorkspaceRoots?: Set<string>;
      configuredAllowedRoots?: string[];
    },
  ) {
    this.engine = engine;
    this.fsService = fsService;
    this.ptyService = ptyService;
    this.dbService = dbService;
    this.defaultWorkspaceRoot = path.resolve(
      defaultWorkspaceRoot || fsService.getWorkspaceRoot() || process.cwd(),
    );
    this.approvedWorkspaceRoots = options?.approvedWorkspaceRoots ?? new Set<string>();
    this.configuredAllowedRoots = (options?.configuredAllowedRoots ?? []).map((r) => path.resolve(r));

    this.bindEngineEvents();
    this.bindServiceEvents();
  }

  public setAutomationService(service: AutomationService): void {
    this.automationService = service;
  }

  public broadcastEvent<K extends keyof ServerToClientEvents>(
    type: K,
    payload: ServerToClientEvents[K],
  ): void {
    this.broadcast(type, payload);
  }

  public subscribeSession(ws: WebSocket, sessionId: string): void {
    if (!sessionId) return;
    let subs = this.sessionSubscribers.get(sessionId);
    if (!subs) {
      subs = new Set<WebSocket>();
      this.sessionSubscribers.set(sessionId, subs);
    }
    subs.add(ws);

    let clientSubs = this.clientSubscriptions.get(ws);
    if (!clientSubs) {
      clientSubs = new Set<string>();
      this.clientSubscriptions.set(ws, clientSubs);
    }
    clientSubs.add(sessionId);
  }

  public unsubscribeSession(ws: WebSocket, sessionId: string): void {
    if (!sessionId) return;
    const subs = this.sessionSubscribers.get(sessionId);
    if (subs) {
      subs.delete(ws);
      if (subs.size === 0) {
        this.sessionSubscribers.delete(sessionId);
      }
    }

    const clientSubs = this.clientSubscriptions.get(ws);
    if (clientSubs) {
      clientSubs.delete(sessionId);
      if (clientSubs.size === 0) {
        this.clientSubscriptions.delete(ws);
      }
    }
  }

  private subscribeTerminal(ws: WebSocket, terminalId: string): void {
    if (!terminalId) return;
    let subs = this.terminalSubscribers.get(terminalId);
    if (!subs) {
      subs = new Set<WebSocket>();
      this.terminalSubscribers.set(terminalId, subs);
    }
    subs.add(ws);
  }

  private ensureTerminalAccess(ws: WebSocket, terminalId: string): boolean {
    const subs = this.terminalSubscribers.get(terminalId);
    if (subs && subs.size > 0) {
      if (subs.has(ws)) {
        return true;
      }
      this.send(ws, 'error', {
        code: 'TERMINAL_ACCESS_DENIED',
        message: st(this.getClientLocale(ws), 'ws.terminalUnauthorized', { terminalId }),
      });
      return false;
    }
    if (terminalId === 'default') {
      this.subscribeTerminal(ws, 'default');
      return true;
    }
    this.send(ws, 'error', {
      code: 'TERMINAL_ACCESS_DENIED',
      message: st(this.getClientLocale(ws), 'ws.terminalNotSubscribed', { terminalId }),
    });
    return false;
  }

  private getClientLocale(ws: WebSocket): AppLocale {
    const existing = this.clientLocales.get(ws);
    if (existing) {
      return existing;
    }
    const dbLocale = this.dbService?.getSetting('locale');
    return isSupportedLocale(dbLocale) ? dbLocale : 'en';
  }

  private removeClient(ws: WebSocket): void {
    this.clients.delete(ws);
    this.clientLocales.delete(ws);
    this.clientWorkspaceRoots.delete(ws);

    const clientSubs = this.clientSubscriptions.get(ws);
    if (clientSubs) {
      for (const sessionId of clientSubs) {
        const subs = this.sessionSubscribers.get(sessionId);
        if (subs) {
          subs.delete(ws);
          if (subs.size === 0) {
            this.sessionSubscribers.delete(sessionId);
          }
        }
      }
      this.clientSubscriptions.delete(ws);
    }

    for (const [terminalId, subs] of this.terminalSubscribers.entries()) {
      if (subs.delete(ws) && subs.size === 0) {
        this.terminalSubscribers.delete(terminalId);
        if (terminalId !== 'default') {
          this.ptyService.closeSession(terminalId);
        }
      }
    }
  }

  public handleConnection(ws: WebSocket, req?: import('node:http').IncomingMessage): void {
    this.clients.add(ws);
    this.clientWorkspaceRoots.set(ws, this.defaultWorkspaceRoot);
    this.subscribeSession(ws, 'default');
    const clientIp = req?.socket?.remoteAddress || 'local';
    console.log(`[WS] Client connected (${clientIp}). Total active clients: ${this.clients.size}`);

    // Send initial workspace info and tree
    this.sendInitialState(ws).catch((err) => {
      console.error('[WS] Failed to send initial state:', err);
    });

    ws.on('message', async (data: Buffer | string) => {
      try {
        const text = data.toString();
        const msg = JSON.parse(text) as ClientMessage;
        await this.handleClientMessage(ws, msg);
      } catch (err: unknown) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        this.send(ws, 'error', {
          code: 'INVALID_MESSAGE',
          message: st(this.getClientLocale(ws), 'ws.invalidMessage', { error: errorMsg }),
        });
      }
    });

    ws.on('close', () => {
      this.removeClient(ws);
      console.log(`[WS] Client disconnected. Total active clients: ${this.clients.size}`);
    });

    ws.on('error', (err) => {
      console.error('[WS] Client socket error:', err);
      this.removeClient(ws);
    });
  }

  private getClientWorkspaceRoot(ws: WebSocket): string {
    return this.clientWorkspaceRoots.get(ws) || this.defaultWorkspaceRoot;
  }

  private setSessionWorkspaceRoot(sessionId: string, resolvedPath: string): void {
    if (!sessionId) return;
    if (this.sessionWorkspaceRoots.has(sessionId)) {
      this.sessionWorkspaceRoots.delete(sessionId);
    }
    this.sessionWorkspaceRoots.set(sessionId, resolvedPath);
    while (this.sessionWorkspaceRoots.size > MAX_SESSION_WORKSPACE_ROOTS) {
      const oldestKey = this.sessionWorkspaceRoots.keys().next().value;
      if (oldestKey === undefined) break;
      this.sessionWorkspaceRoots.delete(oldestKey);
    }
  }

  public removeSessionWorkspaceRoot(sessionId: string): void {
    if (!sessionId) return;
    this.sessionWorkspaceRoots.delete(sessionId);
  }

  public pruneRevokedWorkspaceRoots(): void {
    const allowedRoots = collectAllowedWorkspaceRoots({
      defaultWorkspaceRoot: this.defaultWorkspaceRoot,
      dbService: this.dbService,
      engine: this.engine,
      approvedWorkspaceRoots: this.approvedWorkspaceRoots,
      configuredAllowedRoots: this.configuredAllowedRoots,
    });
    const isAllowed = (target: string): boolean =>
      allowedRoots.some((allowed) => isPathWithinRoot(target, allowed));

    for (const [sessionId, root] of Array.from(this.sessionWorkspaceRoots.entries())) {
      if (!isAllowed(root)) {
        this.sessionWorkspaceRoots.delete(sessionId);
      }
    }
    for (const [ws, root] of Array.from(this.clientWorkspaceRoots.entries())) {
      if (!isAllowed(root)) {
        this.clientWorkspaceRoots.set(ws, this.defaultWorkspaceRoot);
      }
    }
  }

  private getAllowedWorkspaceRoots(_ws: WebSocket): string[] {
    return collectAllowedWorkspaceRoots({
      defaultWorkspaceRoot: this.defaultWorkspaceRoot,
      dbService: this.dbService,
      engine: this.engine,
      approvedWorkspaceRoots: this.approvedWorkspaceRoots,
      configuredAllowedRoots: this.configuredAllowedRoots,
    });
  }

  private resolveValidatedWorkspaceRoot(ws: WebSocket, requestedRoot?: string): string {
    const clientRoot = this.getClientWorkspaceRoot(ws);
    if (!requestedRoot) {
      return clientRoot;
    }
    const resolved = path.resolve(requestedRoot);
    const allowedRoots = this.getAllowedWorkspaceRoots(ws);
    if (!allowedRoots.some((allowed) => isPathWithinRoot(resolved, allowed))) {
      throw new Error(
        st(this.getClientLocale(ws), 'ws.workspaceOutsideAllowedRoots', {
          workspaceRoot: requestedRoot,
        }),
      );
    }
    return resolved;
  }

  private async sendInitialState(ws: WebSocket): Promise<void> {
    const root = this.getClientWorkspaceRoot(ws);
    const info = await this.fsService.getWorkspaceInfo(root);
    this.send(ws, 'workspace:info', info);

    const tree = await this.fsService.getFileTree(1, root);
    this.send(ws, 'workspace:tree', { tree });

    const currentTask = this.engine.getTaskState();
    if (currentTask) {
      this.send(ws, 'task:state', currentTask);
    }
  }

  private async handleClientMessage(
    ws: WebSocket,
    msg: ClientMessage,
  ): Promise<void> {
    switch (msg.type) {
      case 'session:subscribe': {
        const sessionId = msg.payload?.sessionId;
        if (sessionId) {
          this.subscribeSession(ws, sessionId);
          const sessionTaskState = this.engine.getTaskState(sessionId);
          if (sessionTaskState) {
            this.send(ws, 'task:state', sessionTaskState);
          }
          const swarmBoard = this.engine.getSwarmBoardService?.().getBoardState(sessionId);
          if (
            swarmBoard &&
            (swarmBoard.title || swarmBoard.members.length > 0 || swarmBoard.messages.length > 0)
          ) {
            this.send(ws, 'swarm:updated', swarmBoard);
          }
          const schedules = this.engine.getSchedulerService?.().listSchedules(sessionId) || [];
          for (const s of schedules) {
            this.send(ws, 'schedule:created', {
              sessionId,
              scheduleId: s.id,
              kind: s.kind,
              prompt: s.prompt,
              nextRunAt: s.nextRunAt,
              cronExpression: s.cronExpression,
              durationSeconds: s.durationSeconds,
              isDaemon: s.isDaemon,
              iterations: s.iterations,
            });
          }
        }
        break;
      }

      case 'session:unsubscribe': {
        const sessionId = msg.payload?.sessionId;
        if (sessionId) {
          this.unsubscribeSession(ws, sessionId);
        }
        break;
      }

      case 'locale:set': {
        const rawLocale = msg.payload?.locale;
        if (typeof rawLocale === 'string' && rawLocale.trim()) {
          const normalized = normalizeLocale(rawLocale);
          this.clientLocales.set(ws, normalized);
        }
        break;
      }

      case 'session:compact': {
        const sessionId = msg.payload?.sessionId;
        const history = msg.payload?.history;
        if (!sessionId) {
          this.send(ws, 'error', {
            code: 'COMPACT_ERROR',
            message: st(this.getClientLocale(ws), 'ws.missingSessionIdForCompact'),
          });
          break;
        }
        this.subscribeSession(ws, sessionId);
        const stats = this.engine.compactSession(sessionId, history);
        this.broadcastToSession(sessionId, 'session:compacted', {
          sessionId,
          ...stats,
        });
        break;
      }

      case 'workspace:set': {
        const targetPath = msg.payload.path;
        const sessionId =
          'sessionId' in msg.payload && typeof msg.payload.sessionId === 'string'
            ? msg.payload.sessionId
            : undefined;
        if (targetPath) {
          try {
            const resolvedPath = resolveAuthorizedWorkspaceRoot(targetPath, {
              defaultWorkspaceRoot: this.defaultWorkspaceRoot,
              dbService: this.dbService,
              engine: this.engine,
              approvedWorkspaceRoots: this.approvedWorkspaceRoots,
              configuredAllowedRoots: this.configuredAllowedRoots,
            });
            if (!fsSync.existsSync(resolvedPath) || !fsSync.statSync(resolvedPath).isDirectory()) {
              throw new Error(
                st(this.getClientLocale(ws), 'ws.workspaceDirNotFound', { path: targetPath }),
              );
            }

            const info = await this.fsService.getWorkspaceInfo(resolvedPath);
            const tree = await this.fsService.getFileTree(1, resolvedPath);

            this.clientWorkspaceRoots.set(ws, resolvedPath);
            if (sessionId) {
              this.setSessionWorkspaceRoot(sessionId, resolvedPath);
            }

            this.send(ws, 'workspace:info', info);
            this.send(ws, 'workspace:tree', { tree });
          } catch (err: unknown) {
            const errorMsg = err instanceof Error ? err.message : String(err);
            console.error('[WS] Failed to switch workspace directory:', errorMsg);
            this.send(ws, 'error', {
              code: 'WORKSPACE_SET_ERROR',
              message: st(this.getClientLocale(ws), 'ws.workspaceSetFailed', { error: errorMsg }),
            });
          }
        }
        break;
      }

      case 'user:prompt': {
        const {
          sessionId,
          prompt,
          attachments,
          mode,
          provider,
          model,
          apiKey,
          baseURL,
          autoApprove,
          thinkingDepth,
          contextFiles,
          workspaceRoot,
          history,
          maxTurns,
          autoTest,
          testCommand,
          enableWorktree,
          enableCheckpoint,
          subagentsEnabled,
          modelTierMap,
          strictOrchestration,
          contextWindow,
          locale,
        } = msg.payload;

        const effectiveLocale =
          typeof locale === 'string' && locale.trim()
            ? normalizeLocale(locale, this.getClientLocale(ws))
            : this.getClientLocale(ws);
        if (typeof locale === 'string' && locale.trim()) {
          this.clientLocales.set(ws, effectiveLocale);
        }

        if (sessionId) {
          this.subscribeSession(ws, sessionId);
        }

        let validatedRequestedRoot: string | undefined;
        if (workspaceRoot) {
          try {
            validatedRequestedRoot = this.resolveValidatedWorkspaceRoot(ws, workspaceRoot);
          } catch (err: unknown) {
            const errorMsg = err instanceof Error ? err.message : String(err);
            this.send(ws, 'error', {
              code: 'TASK_EXECUTION_ERROR',
              message: errorMsg,
              sessionId,
            });
            break;
          }
        }

        const allowedRoots = this.getAllowedWorkspaceRoots(ws);
        const isRootStillAllowed = (candidate: string): boolean =>
          allowedRoots.some((allowed) => isPathWithinRoot(candidate, allowed));

        let cachedSessionRoot = sessionId ? this.sessionWorkspaceRoots.get(sessionId) : undefined;
        if (cachedSessionRoot && !isRootStillAllowed(cachedSessionRoot)) {
          this.sessionWorkspaceRoots.delete(sessionId!);
          cachedSessionRoot = undefined;
        }
        let currentClientRoot = this.getClientWorkspaceRoot(ws);
        if (!isRootStillAllowed(currentClientRoot)) {
          currentClientRoot = this.defaultWorkspaceRoot;
          this.clientWorkspaceRoots.set(ws, this.defaultWorkspaceRoot);
        }

        const effectiveWorkspaceRoot =
          validatedRequestedRoot ||
          cachedSessionRoot ||
          currentClientRoot;

        if (sessionId && effectiveWorkspaceRoot) {
          this.setSessionWorkspaceRoot(sessionId, effectiveWorkspaceRoot);
        }
        if (validatedRequestedRoot) {
          this.clientWorkspaceRoots.set(ws, validatedRequestedRoot);
        }

        const dbApiKey = provider && this.dbService
          ? this.dbService.getApiKey(provider, { oauthFallback: false }) || undefined
          : undefined;

        const trimmedApiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
        const usingDbApiKey =
          (provider !== 'custom' && Boolean(dbApiKey)) ||
          (!trimmedApiKey && Boolean(dbApiKey));

        // Built-in providers (cline, anthropic, openai, antigravity, etc.) store encrypted keys in the DB.
        // If a DB key exists for this provider, prioritize it over client-sent payload unless provider is 'custom'.
        let effectiveApiKey = (provider !== 'custom' && dbApiKey)
          ? dbApiKey
          : (apiKey || dbApiKey);

        const dbBaseUrl = provider && this.dbService
          ? (this.dbService.getSetting(`base_url_${provider}`) || (provider === 'custom' ? this.dbService.getSetting('custom_base_url') : null) || undefined)
          : undefined;
        const normalizedClientBaseUrl =
          typeof baseURL === 'string' && baseURL.trim()
            ? stripTrailingChars(baseURL.trim(), '/').toLowerCase()
            : undefined;
        const normalizedDbBaseUrl =
          dbBaseUrl && dbBaseUrl.trim()
            ? stripTrailingChars(dbBaseUrl.trim(), '/').toLowerCase()
            : undefined;
        const isBaseUrlOverride =
          Boolean(normalizedClientBaseUrl) && normalizedClientBaseUrl !== normalizedDbBaseUrl;
        const allowClientBaseUrl = !(usingDbApiKey && provider !== 'custom');
        let effectiveBaseURL = (allowClientBaseUrl ? (baseURL || dbBaseUrl) : dbBaseUrl) || undefined;
        if (provider === 'custom' && usingDbApiKey && isBaseUrlOverride) {
          effectiveApiKey = undefined;
        }

        if (effectiveBaseURL && provider) {
          try {
            assertSafeProviderBaseUrl(effectiveBaseURL, provider);
          } catch (err: unknown) {
            const errorMsg = err instanceof Error ? err.message : String(err);
            this.send(ws, 'error', {
              code: 'TASK_EXECUTION_ERROR',
              message: errorMsg,
              sessionId,
            });
            break;
          }
        }
        if (effectiveBaseURL) {
          try {
            const parsedEffective = new URL(effectiveBaseURL);
            if (isUnsafeMetadataHost(parsedEffective.hostname)) {
              throw new Error(`Unsafe baseURL host '${parsedEffective.hostname}'`);
            }
          } catch (err: unknown) {
            if (provider && provider !== 'antigravity') {
              const errorMsg = err instanceof Error ? err.message : String(err);
              this.send(ws, 'error', {
                code: 'TASK_EXECUTION_ERROR',
                message: errorMsg,
                sessionId,
              });
              break;
            }
          }
        }

        // Anthropic provider with a Claude Pro/Max subscription login.
        let anthropicOAuth = false;
        let openaiOAuth = false;
        let openaiAccountId: string | undefined;
        let effectiveModel = model;
        const isLocalOnly = this.engine.isLocalOnlyMode();
        if (provider === 'antigravity' && effectiveModel) {
          effectiveModel = composeAntigravityModel(effectiveModel, thinkingDepth);
        }
        if (!isLocalOnly && provider === 'anthropic' && !effectiveApiKey && this.dbService) {
          try {
            const session = await AnthropicAuthPage.ensureSession(this.dbService);
            if (session) {
              effectiveApiKey = session.accessToken;
              anthropicOAuth = true;
              // Never send an OAuth subscription token to a client-overridden baseURL
              effectiveBaseURL = undefined;
              console.log('[WS] Using Claude subscription (OAuth) for Anthropic provider.');
            }
          } catch (err) {
            console.warn('[WS] Failed to resolve Claude session:', err);
          }
        }

        if (!isLocalOnly && provider === 'openai' && !effectiveApiKey && this.dbService) {
          try {
            const session = await OpenAIAuthPage.ensureSession(this.dbService, effectiveLocale);
            if (session) {
              effectiveApiKey = session.accessToken;
              openaiAccountId = session.accountId;
              openaiOAuth = true;
              // Never send an OAuth subscription token to a client-overridden baseURL
              effectiveBaseURL = undefined;
              const subscriptionModels = await OpenAIAuthPage.fetchSubscriptionModels(
                session,
                effectiveLocale,
              );
              if (!effectiveModel || !subscriptionModels.some((item) => item.id === effectiveModel)) {
                effectiveModel = subscriptionModels[0]!.id;
                console.log(`[WS] Selected OpenAI model is unavailable; using ${effectiveModel}.`);
              }
              console.log('[WS] Using ChatGPT subscription (OAuth) for OpenAI provider.');
            }
          } catch (err) {
            console.warn('[WS] Failed to resolve OpenAI subscription session:', err);
          }
        }

        const dbAgyMode = this.dbService ? this.dbService.getSetting('antigravity_bridge_mode') : undefined;
        const envAgyMode = process.env.ANTIGRAVITY_AGY_MODE || process.env.ANTIGRAVITY_EXECUTION_MODE;
        const legacyRawAgyMode = String(msg.payload.antigravityMode || dbAgyMode || envAgyMode || '').toLowerCase();
        if (legacyRawAgyMode === 'direct' && !WebSocketHandler.loggedLegacyDirectModeWarning) {
          WebSocketHandler.loggedLegacyDirectModeWarning = true;
          console.warn(
            '[WS] Antigravity "direct" execution mode is deprecated and ignored; running in ACP mode.',
          );
        }

        let effectiveModelTierMap = sanitizeModelTierMap(modelTierMap);
        if (effectiveModelTierMap === undefined && provider && this.dbService) {
          const dbTierMapsRaw = this.dbService.getSetting('subagent_model_tier_maps');
          if (dbTierMapsRaw) {
            try {
              const parsed = JSON.parse(dbTierMapsRaw) as unknown;
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const providerMap = (parsed as Record<string, unknown>)[provider];
                effectiveModelTierMap = sanitizeModelTierMap(providerMap);
              }
            } catch {
              // Ignore malformed DB setting
            }
          }
        }

        const effectiveStrictOrchestration =
          typeof strictOrchestration === 'boolean'
            ? strictOrchestration
            : this.dbService?.getSetting('strict_orchestration') === 'true';

        const trimmedLeadingPrompt = typeof prompt === 'string' ? prompt.trimStart() : '';
        const automationSlashMatch = AUTOMATION_SLASH_REGEX.exec(trimmedLeadingPrompt);
        if (automationSlashMatch && this.automationService) {
          const description = (automationSlashMatch[1] ?? '').trim();
          const targetInput =
            description || 'Every weekday at 09:00 check open PRs and summarize findings';
          this.automationService
            .draftFromNaturalLanguage({
              input: targetInput,
              workspaceRoot: effectiveWorkspaceRoot,
              scope: 'workspace',
            })
            .then((draft) => {
              this.send(ws, 'automation:draft', { sessionId, draft });
              this.send(ws, 'chat:token', {
                sessionId,
                text: `已產生自動化草稿「${draft.name}」（\`${draft.cronExpression}\` / \`${draft.timezone}\`，解析來源：${draft.parserSource}）。請於 Automations 分頁確認自包含 prompt 後再儲存（新建預設 paused）。`,
              });
              this.send(ws, 'task:status', {
                status: 'completed',
                taskId: '',
                sessionId,
              });
            })
            .catch((err: unknown) => {
              const errorMsg = err instanceof Error ? err.message : String(err);
              this.send(ws, 'error', {
                code: 'AUTOMATION_DRAFT_ERROR',
                message: errorMsg,
                sessionId,
              });
              this.send(ws, 'task:status', {
                status: 'error',
                taskId: '',
                sessionId,
              });
            });
          break;
        }

        const swarmSlashMatch = SWARM_SLASH_REGEX.exec(trimmedLeadingPrompt);
        const effectiveSubagentsEnabled = swarmSlashMatch ? true : subagentsEnabled;
        const effectivePrompt = swarmSlashMatch
          ? (() => {
              const taskBody = (swarmSlashMatch[1] ?? '').trim();
              return taskBody
                ? `${SWARM_COORDINATOR_DIRECTIVE}\n\n${taskBody}`
                : SWARM_COORDINATOR_DIRECTIVE;
            })()
          : prompt;

        this.engine
          .startTask(effectivePrompt, {
            sessionId,
            attachments,
            mode: normalizeAgentMode(mode),
            locale: effectiveLocale,
            provider,
            model: effectiveModel,
            apiKey: effectiveApiKey,
            baseURL: effectiveBaseURL,
            autoApprove,
            thinkingDepth,
            contextFiles,
            workspaceRoot: effectiveWorkspaceRoot,
            history,
            anthropicOAuth,
            openaiOAuth,
            openaiAccountId,
            maxTurns,
            autoTest,
            testCommand,
            enableWorktree,
            enableCheckpoint,
            subagentsEnabled: effectiveSubagentsEnabled,
            modelTierMap: effectiveModelTierMap,
            strictOrchestration: effectiveStrictOrchestration,
            contextWindow,
          })
          .catch((err: unknown) => {
            const errorMsg = err instanceof Error ? err.message : String(err);
            console.error('[WS] Task execution error:', errorMsg);
            this.send(ws, 'error', {
              code: 'TASK_EXECUTION_ERROR',
              message: errorMsg,
              sessionId,
            });
            this.send(ws, 'task:status', {
              status: 'error',
              taskId: '',
              sessionId,
            });
          });
        break;
      }

      case 'task:new': {
        const sessionId = 'sessionId' in msg.payload ? msg.payload.sessionId : undefined;
        if (sessionId) {
          this.subscribeSession(ws, sessionId);
        }
        this.engine.resetSession(sessionId);
        break;
      }

      case 'task:cancel': {
        const sessionId = msg.payload && 'sessionId' in msg.payload ? msg.payload.sessionId : undefined;
        if (sessionId) {
          this.subscribeSession(ws, sessionId);
        }
        this.engine.cancelTask(msg.payload);
        break;
      }

      case 'subagent:kill': {
        const { subagentId, sessionId } = msg.payload;
        if (subagentId) {
          this.engine.getSubagentManager().manageSubagents('kill', [subagentId], sessionId);
        }
        break;
      }

      case 'checkpoint:rollback': {
        const sessionId = msg.payload?.sessionId;
        const checkpointId = msg.payload?.checkpointId;
        if (sessionId) {
          this.subscribeSession(ws, sessionId);
        }
        this.engine
          .rollbackCheckpoint(sessionId, checkpointId)
          .then(async (res) => {
            if (res.success) {
              const root = this.getClientWorkspaceRoot(ws);
              const tree = await this.fsService.getFileTree(1, root);
              this.send(ws, 'workspace:tree', { tree });
            }
          })
          .catch((err: unknown) => {
            const errorMsg = err instanceof Error ? err.message : String(err);
            this.send(ws, 'error', {
              code: 'ROLLBACK_ERROR',
              message: errorMsg,
              sessionId,
            });
          });
        break;
      }

      case 'checkpoint:prune': {
        try {
          const requestedRoot =
            msg.payload && 'workspaceRoot' in msg.payload && msg.payload.workspaceRoot
              ? msg.payload.workspaceRoot
              : undefined;
          const workspace = this.resolveValidatedWorkspaceRoot(ws, requestedRoot);
          const maxRetained = msg.payload && 'maxRetained' in msg.payload ? msg.payload.maxRetained : undefined;
          this.engine
            .pruneCheckpointsAndBranches(workspace, maxRetained)
            .catch((err: unknown) => {
              const errorMsg = err instanceof Error ? err.message : String(err);
              this.send(ws, 'error', {
                code: 'CHECKPOINT_PRUNE_ERROR',
                message: errorMsg,
              });
            });
        } catch (err: unknown) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          this.send(ws, 'error', {
            code: 'CHECKPOINT_PRUNE_ERROR',
            message: errorMsg,
          });
        }
        break;
      }

      case 'worktree:merge': {
        const sessionId = msg.payload?.sessionId;
        if (sessionId) {
          this.subscribeSession(ws, sessionId);
          this.engine
            .mergeWorktree(sessionId, msg.payload?.commitMessage)
            .then(async (res) => {
              if (res.success) {
                const root = this.getClientWorkspaceRoot(ws);
                const tree = await this.fsService.getFileTree(1, root);
                this.send(ws, 'workspace:tree', { tree });
              }
            })
            .catch((err: unknown) => {
              const errorMsg = err instanceof Error ? err.message : String(err);
              this.send(ws, 'error', {
                code: 'WORKTREE_MERGE_ERROR',
                message: errorMsg,
                sessionId,
              });
            });
        }
        break;
      }

      case 'worktree:discard': {
        const sessionId = msg.payload?.sessionId;
        if (sessionId) {
          this.subscribeSession(ws, sessionId);
          this.engine
            .discardWorktree(sessionId)
            .catch((err: unknown) => {
              const errorMsg = err instanceof Error ? err.message : String(err);
              this.send(ws, 'error', {
                code: 'WORKTREE_DISCARD_ERROR',
                message: errorMsg,
                sessionId,
              });
            });
        }
        break;
      }

      case 'swarm:post': {
        const { sessionId, content, channel } = msg.payload || {};
        if (sessionId) {
          this.subscribeSession(ws, sessionId);
        }
        if (!sessionId || typeof content !== 'string' || !content.trim()) {
          this.send(ws, 'error', {
            code: 'SWARM_POST_ERROR',
            message: st(this.getClientLocale(ws), 'ws.swarmPostMissingFields'),
            sessionId,
          });
          break;
        }
        this.engine.postUserSwarmMessage(sessionId, content, channel);
        break;
      }

      case 'swarm:model': {
        const { sessionId, name, model } = msg.payload || {};
        if (sessionId) {
          this.subscribeSession(ws, sessionId);
        }
        if (!sessionId || !name || !model) {
          this.send(ws, 'error', {
            code: 'SWARM_MODEL_ERROR',
            message: st(this.getClientLocale(ws), 'ws.swarmModelMissingFields'),
            sessionId,
          });
          break;
        }
        this.engine
          .switchSwarmMemberModel(sessionId, name, model)
          .then((res) => {
            if (!res.success) {
              this.send(ws, 'error', {
                code: 'SWARM_MODEL_ERROR',
                message: res.message,
                sessionId,
              });
            }
          })
          .catch((err: unknown) => {
            const errorMsg = err instanceof Error ? err.message : String(err);
            this.send(ws, 'error', {
              code: 'SWARM_MODEL_ERROR',
              message: errorMsg,
              sessionId,
            });
          });
        break;
      }

      case 'swarm:worktree': {
        const { sessionId, subagentId, action, commitMessage } = msg.payload || {};
        if (sessionId) {
          this.subscribeSession(ws, sessionId);
        }
        if (!sessionId || !subagentId || (action !== 'merge' && action !== 'discard')) {
          this.send(ws, 'error', {
            code: 'SWARM_WORKTREE_ERROR',
            message: st(this.getClientLocale(ws), 'ws.swarmWorktreeInvalidPayload'),
            sessionId,
          });
          break;
        }
        this.engine
          .manageSwarmWorktree(sessionId, subagentId, action, commitMessage)
          .then(async (res) => {
            if (!res.success) {
              this.send(ws, 'error', {
                code: 'SWARM_WORKTREE_ERROR',
                message: res.message,
                sessionId,
              });
              return;
            }
            if (action === 'merge') {
              const root = this.getClientWorkspaceRoot(ws);
              const tree = await this.fsService.getFileTree(1, root);
              this.send(ws, 'workspace:tree', { tree });
            }
          })
          .catch((err: unknown) => {
            const errorMsg = err instanceof Error ? err.message : String(err);
            this.send(ws, 'error', {
              code: 'SWARM_WORKTREE_ERROR',
              message: errorMsg,
              sessionId,
            });
          });
        break;
      }

      case 'swarm:plan': {
        const { sessionId, plan } = msg.payload || {};
        if (sessionId) {
          this.subscribeSession(ws, sessionId);
        }
        if (!sessionId || !plan || typeof plan !== 'object') {
          this.send(ws, 'error', {
            code: 'SWARM_PLAN_ERROR',
            message: st(this.getClientLocale(ws), 'ws.swarmPlanMissingFields'),
            sessionId,
          });
          break;
        }
        this.engine.setSwarmPlan(sessionId, plan);
        break;
      }

      case 'tool:approve': {
        const { toolCallId, approved, feedback, sessionId } = msg.payload;
        if (sessionId) {
          this.subscribeSession(ws, sessionId);
        }
        this.engine.handleApproval(toolCallId, approved, feedback, sessionId);
        break;
      }

      case 'question:answer': {
        const { toolCallId, answers, customInput, sessionId } = msg.payload;
        if (sessionId) {
          this.subscribeSession(ws, sessionId);
        }
        this.engine.handleAnswerQuestion(toolCallId, answers, customInput, sessionId);
        break;
      }

      case 'terminal:input': {
        const terminalId = msg.payload.terminalId || 'default';
        if (!this.ensureTerminalAccess(ws, terminalId)) {
          break;
        }
        this.ptyService.write(msg.payload.data, terminalId);
        break;
      }

      case 'terminal:resize': {
        const terminalId = msg.payload.terminalId || 'default';
        if (!this.ensureTerminalAccess(ws, terminalId)) {
          break;
        }
        const safeCols = parseTerminalDimension(msg.payload.cols);
        const safeRows = parseTerminalDimension(msg.payload.rows);
        if (safeCols === null || safeRows === null) {
          this.send(ws, 'error', {
            code: 'TERMINAL_RESIZE_ERROR',
            message: st(this.getClientLocale(ws), 'ws.invalidTerminalDimensions'),
          });
          break;
        }
        this.ptyService.resize(safeCols, safeRows, terminalId);
        break;
      }

      case 'terminal:create': {
        try {
          const terminalId = ('terminalId' in msg.payload && msg.payload.terminalId) || `term_${Date.now()}`;
          const existingSubs = this.terminalSubscribers.get(terminalId);
          if (existingSubs && existingSubs.size > 0 && !existingSubs.has(ws)) {
            throw new Error(
              st(this.getClientLocale(ws), 'ws.terminalAlreadyOwned', { terminalId }),
            );
          }

          let validatedShell: string | undefined;
          if ('shell' in msg.payload && msg.payload.shell !== undefined) {
            if (typeof msg.payload.shell !== 'string') {
              throw new Error(st(this.getClientLocale(ws), 'ws.invalidShellParam'));
            }
            const trimmedShell = msg.payload.shell.trim();
            if (trimmedShell.length > 0) {
              if (trimmedShell.includes('\0')) {
                throw new Error(
                  st(this.getClientLocale(ws), 'ws.invalidShellPath', { shell: trimmedShell }),
                );
              }
              const hasPathSyntax =
                trimmedShell.includes('/') ||
                trimmedShell.includes('\\') ||
                trimmedShell.includes(':');
              if (hasPathSyntax) {
                if (process.platform === 'win32' || !ALLOWED_UNIX_SHELL_PATHS.has(trimmedShell)) {
                  throw new Error(
                    st(this.getClientLocale(ws), 'ws.shellNotAllowed', { shell: trimmedShell }),
                  );
                }
                validatedShell = trimmedShell;
              } else {
                const shellBase = trimmedShell.toLowerCase();
                if (!ALLOWED_SHELL_BASENAMES.has(shellBase)) {
                  throw new Error(
                    st(this.getClientLocale(ws), 'ws.shellNotAllowed', { shell: trimmedShell }),
                  );
                }
                validatedShell = shellBase;
              }
            }
          }

          let safeCols: number | undefined;
          if ('cols' in msg.payload && msg.payload.cols !== undefined) {
            const parsedCols = parseTerminalDimension(msg.payload.cols);
            if (parsedCols === null) {
              throw new Error(st(this.getClientLocale(ws), 'ws.invalidTerminalDimensions'));
            }
            safeCols = parsedCols;
          }
          let safeRows: number | undefined;
          if ('rows' in msg.payload && msg.payload.rows !== undefined) {
            const parsedRows = parseTerminalDimension(msg.payload.rows);
            if (parsedRows === null) {
              throw new Error(st(this.getClientLocale(ws), 'ws.invalidTerminalDimensions'));
            }
            safeRows = parsedRows;
          }

          const requestedRoot =
            'workspaceRoot' in msg.payload && msg.payload.workspaceRoot
              ? msg.payload.workspaceRoot
              : undefined;
          const root = this.resolveValidatedWorkspaceRoot(ws, requestedRoot);
          this.ptyService.createSession(terminalId, {
            workspaceRoot: root,
            cols: safeCols,
            rows: safeRows,
            shell: validatedShell,
          });
          this.subscribeTerminal(ws, terminalId);
        } catch (err: unknown) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          this.send(ws, 'error', {
            code: 'TERMINAL_CREATE_ERROR',
            message: errorMsg,
          });
        }
        break;
      }

      case 'terminal:close': {
        if ('terminalId' in msg.payload && msg.payload.terminalId) {
          const terminalId = msg.payload.terminalId;
          if (!this.ensureTerminalAccess(ws, terminalId)) {
            break;
          }
          this.ptyService.closeSession(terminalId);
          this.terminalSubscribers.delete(terminalId);
        }
        break;
      }

      case 'file:open': {
        try {
          const primaryRoot = this.resolveValidatedWorkspaceRoot(ws, msg.payload.workspaceRoot);
          const clientRoot = this.getClientWorkspaceRoot(ws);
          const activeWorktreeRoots = this.engine
            .getActiveWorktreePaths()
            .map((wtPath) => path.resolve(wtPath));
          const candidateRoots = Array.from(
            new Set([
              primaryRoot,
              ...[clientRoot, ...activeWorktreeRoots].filter((r) => !isFilesystemRoot(r)),
            ]),
          );

          let content: string | undefined;
          let lastErr: unknown;
          for (const candidateRoot of candidateRoots) {
            try {
              content = await this.fsService.readFile(msg.payload.path, candidateRoot);
              break;
            } catch (readErr: unknown) {
              lastErr = readErr;
              // Relative paths only resolve against primaryRoot; only retry other trusted roots for absolute paths (e.g. worktrees)
              if (!path.isAbsolute(msg.payload.path)) {
                throw readErr;
              }
            }
          }
          if (content === undefined) {
            throw lastErr;
          }
          this.send(ws, 'file:content', { path: msg.payload.path, content });
        } catch (err: unknown) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          this.send(ws, 'error', {
            code: 'FILE_READ_ERROR',
            message: errorMsg,
          });
        }
        break;
      }

      case 'file:save': {
        try {
          const root = this.resolveValidatedWorkspaceRoot(ws, msg.payload.workspaceRoot);
          await this.fsService.writeFile(msg.payload.path, msg.payload.content, root);
        } catch (err: unknown) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          this.send(ws, 'error', {
            code: 'FILE_WRITE_ERROR',
            message: errorMsg,
          });
        }
        break;
      }

      case 'workspace:refresh': {
        try {
          const requestedRoot =
            'workspaceRoot' in msg.payload && msg.payload.workspaceRoot
              ? msg.payload.workspaceRoot
              : undefined;
          const root = this.resolveValidatedWorkspaceRoot(ws, requestedRoot);

          if (requestedRoot) {
            this.clientWorkspaceRoots.set(ws, root);
          }

          const info = await this.fsService.getWorkspaceInfo(root);
          this.send(ws, 'workspace:info', info);
          const tree = await this.fsService.getFileTree(1, root);
          this.send(ws, 'workspace:tree', { tree });
        } catch (err: unknown) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          this.send(ws, 'error', {
            code: 'WORKSPACE_REFRESH_ERROR',
            message: errorMsg,
          });
        }
        break;
      }

      case 'workspace:getDir': {
        try {
          const requestedRoot =
            msg.payload && 'workspaceRoot' in msg.payload && msg.payload.workspaceRoot
              ? msg.payload.workspaceRoot
              : undefined;
          const root = this.resolveValidatedWorkspaceRoot(ws, requestedRoot);
          const targetRelPath = (msg.payload && 'path' in msg.payload && msg.payload.path) || '';
          const children = await this.fsService.getDirectoryNodes(targetRelPath, root);
          this.send(ws, 'workspace:dir', { path: targetRelPath, children, workspaceRoot: root });
        } catch (err: unknown) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          this.send(ws, 'error', {
            code: 'DIR_READ_ERROR',
            message: errorMsg,
          });
        }
        break;
      }
    }
  }

  public send<K extends keyof ServerToClientEvents>(
    ws: WebSocket,
    type: K,
    payload: ServerToClientEvents[K],
  ): void {
    if (ws.readyState === ws.OPEN) {
      const message: ServerMessage = {
        type,
        payload,
        timestamp: Date.now(),
      } as ServerMessage;
      ws.send(JSON.stringify(message));
    }
  }

  public broadcast<K extends keyof ServerToClientEvents>(
    type: K,
    payload: ServerToClientEvents[K],
  ): void {
    const message: ServerMessage = {
      type,
      payload,
      timestamp: Date.now(),
    } as ServerMessage;
    const json = JSON.stringify(message);

    for (const client of this.clients) {
      if (client.readyState === client.OPEN) {
        client.send(json);
      }
    }
  }

  public broadcastToSession<K extends keyof ServerToClientEvents>(
    sessionId: string,
    type: K,
    payload: ServerToClientEvents[K],
  ): void {
    const subs = this.sessionSubscribers.get(sessionId);
    if (!subs || subs.size === 0) {
      return;
    }
    const message: ServerMessage = {
      type,
      payload,
      timestamp: Date.now(),
    } as ServerMessage;
    const json = JSON.stringify(message);

    for (const client of subs) {
      if (client.readyState === client.OPEN) {
        client.send(json);
      }
    }
  }

  private bindEngineEvents(): void {
    const forwardEvents: Array<keyof ServerToClientEvents> = [
      'chat:token',
      'chat:thinking',
      'task:status',
      'task:state',
      'question:ask',
      'tool:request',
      'tool:result',
      'file:diff',
      'terminal:data',
      'subagent:spawned',
      'subagent:status',
      'subagent:token',
      'subagent:tool',
      'subagent:completed',
      'wakeup:queued',
      'schedule:created',
      'schedule:triggered',
      'schedule:cancelled',
      'swarm:updated',
      'swarm:message',
      'swarm:quota',
      'swarm:stall',
      'test:result',
      'file:diagnostics',
      'checkpoint:created',
      'checkpoint:restored',
      'checkpoint:pruned',
      'worktree:status',
      'probe:result',
      'memory:learned',
      'hook:executed',
      'mcp:apps:updated',
      'error',
    ];

    const forwardEvent = <K extends keyof ServerToClientEvents>(eventName: K) => {
      this.engine.on(eventName, (payload: ServerToClientEvents[K]) => {
        if (
          payload &&
          typeof payload === 'object' &&
          'sessionId' in payload &&
          typeof payload.sessionId === 'string' &&
          payload.sessionId
        ) {
          this.broadcastToSession(payload.sessionId, eventName, payload);
        } else {
          this.broadcast(eventName, payload);
        }
      });
    };

    for (const eventName of forwardEvents) {
      forwardEvent(eventName);
    }
  }

  private bindServiceEvents(): void {
    this.fsService.onTreeChange((tree, changedRoot) => {
      for (const client of this.clients) {
        const clientRoot = this.getClientWorkspaceRoot(client);
        if (clientRoot === changedRoot) {
          this.send(client, 'workspace:tree', { tree });
        }
      }
    });

    this.fsService.onDirChange((relPath, children, changedRoot) => {
      for (const client of this.clients) {
        const clientRoot = this.getClientWorkspaceRoot(client);
        if (clientRoot === changedRoot) {
          this.send(client, 'workspace:dir', { path: relPath, children, workspaceRoot: changedRoot });
        }
      }
    });

    this.ptyService.onData((data, terminalId) => {
      const subs = this.terminalSubscribers.get(terminalId);
      if (!subs || subs.size === 0) {
        return;
      }
      const message: ServerMessage = {
        type: 'terminal:data',
        payload: { data, terminalId },
        timestamp: Date.now(),
      } as ServerMessage;
      const json = JSON.stringify(message);
      for (const client of subs) {
        if (client.readyState === client.OPEN) {
          client.send(json);
        }
      }
    });
  }
}
