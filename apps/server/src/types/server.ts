import type * as http from 'node:http';
import type { WebSocketServer } from 'ws';
import type {
  AgentCoreEngine,
  AutomationCredentialResolver,
  AutomationPromptGenerator,
  AutomationService,
  CustomAgentBoardDispatcher,
} from '@harni/agent-core';
import type { AppLocale, LLMProviderType } from '@harni/types';
import type { FSService } from '../services/fsService.js';
import type { PTYService } from '../services/ptyService.js';
import type { DBService } from '../services/dbService.js';
import type { McpOAuthService } from '../services/mcpOAuthService.js';
import type { WebSocketHandler } from '../ws/wsHandler.js';

export interface ServerConfig {
  port?: number;
  host?: string;
  authToken?: string;
  workspaceRoot?: string;
  allowedWorkspaceRoots?: string[];
  defaultProvider?: LLMProviderType;
  defaultModel?: string;
  apiKey?: string;
  baseURL?: string;
  dbPath?: string;
  maxBodySize?: number;
  experienceLearningEnabled?: boolean;
  experienceStorageDir?: string;
  automationGlobalExportPath?: string;
  automationCredentialResolver?: AutomationCredentialResolver;
  automationPromptGenerator?: AutomationPromptGenerator;
  automationJitterFn?: (maxMs: number) => number;
  automationNowFn?: () => number;
  automationWebhookFetch?: typeof fetch;
  automationWebhookRetryBaseDelayMs?: number;
  automationAgentBoardFetch?: typeof fetch;
  automationAgentBoardDispatcher?: CustomAgentBoardDispatcher;
  automationDaemonStatePath?: string;
}

export interface ReadBodyOptions {
  maxBodySize?: number;
}

export interface AppInstance {
  server: http.Server;
  wss: WebSocketServer;
  engine: AgentCoreEngine;
  fsService: FSService;
  ptyService: PTYService;
  dbService: DBService;
  automationService: AutomationService;
  wsHandler: WebSocketHandler;
  port: number;
  start: () => Promise<number>;
  stop: () => Promise<void>;
}

export interface ServerContext {
  workspaceRoot: string;
  approvedWorkspaceRoots: Set<string>;
  configuredAllowedRoots: string[];
  authToken?: string;
  isLoopbackBinding: boolean;
  maxBodySize: number;
  readBodyOpts: ReadBodyOptions;
  engine: AgentCoreEngine;
  fsService: FSService;
  ptyService: PTYService;
  dbService: DBService;
  mcpOAuthService: McpOAuthService;
  automationService: AutomationService;
  automationDaemonStatePath?: string;
  wsHandler: WebSocketHandler;
}

export interface RequestContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  params: Record<string, string>;
  ctx: ServerContext;
  locale: AppLocale;
}

export type RouteHandler = (rc: RequestContext) => Promise<boolean | void> | boolean | void;
