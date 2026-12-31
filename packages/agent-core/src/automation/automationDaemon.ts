import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import {
  roundUsd,
  type AutomationDaemonStatus,
  type AutomationInboundEvent,
  type AutomationRunRecord,
  type AutomationTriggerAuditRecord,
} from '@harni/types';
import { AgentCoreEngine } from '../engine.js';
import type { BaseLLMProvider } from '../providers/baseProvider.js';
import { redactSecrets } from '../utils/secretGuard.js';
import {
  InMemoryAutomationSecretVault,
  type AutomationSecretVault,
} from './automationNotificationService.js';
import type { AutomationCredentialResolver } from './automationRunner.js';
import { AutomationService } from './automationService.js';
import { SqliteAutomationStore } from './sqliteAutomationStore.js';

const execFileAsync = promisify(execFile);

const DEFAULT_GIT_POLL_INTERVAL_MS = 10_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const FILE_WATCH_DEBOUNCE_MS = 300;
const MAX_INBOUND_BODY_BYTES = 1024 * 1024; // 1 MiB

const SELF_HOSTED_NOTE =
  'Self-hosted local headless daemon running on your own machine/server (no cloud hosting).';

export interface AutomationDaemonOptions {
  workspaceRoot?: string;
  dbPath?: string;
  stateFilePath?: string;
  logFilePath?: string;
  httpPort?: number;
  disableHttp?: boolean;
  httpBindHost?: string;
  watchFiles?: boolean;
  pollGitIntervalMs?: number;
  heartbeatIntervalMs?: number;
  credentialResolver?: AutomationCredentialResolver;
  secretVault?: AutomationSecretVault;
  customProvider?: BaseLLMProvider;
  localOnlyMode?: boolean;
  nowFn?: () => number;
  logger?: (line: string) => void;
}

export function getDefaultDaemonStateFilePath(): string {
  return path.join(os.homedir(), '.harni', 'daemon.json');
}

export function getDefaultDaemonLogFilePath(): string {
  return path.join(os.homedir(), '.harni', 'logs', 'automation-daemon.log');
}

export function getDefaultAutomationDbPath(): string {
  return path.join(os.homedir(), '.harni', 'harni.db');
}

function shouldIgnoreWatchedRelativePath(relPosix: string): boolean {
  const norm = relPosix.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) return true;
  const parts = norm.split('/');
  for (const part of parts) {
    if (
      part === '.git' ||
      part === '.harni' ||
      part === 'node_modules' ||
      part === '.harni-worktrees' ||
      part === 'dist' ||
      part === '.turbo'
    ) {
      return true;
    }
  }
  const base = path.posix.basename(norm).toLowerCase();
  if (base === '.env' || base.startsWith('.env.')) return true;
  if (base.endsWith('.log') || base.endsWith('.db-wal') || base.endsWith('.db-shm')) {
    return true;
  }
  return false;
}

async function runGitCommand(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    timeout: 5000,
    windowsHide: true,
    maxBuffer: 512 * 1024,
  });
  return String(stdout ?? '').trim();
}

function writeAtomicJson(targetPath: string, data: unknown): void {
  const resolved = path.resolve(targetPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const tmpPath = `${resolved}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, resolved);
}

export class AutomationDaemon {
  private readonly workspaceRoot: string;
  private readonly dbPath: string;
  private readonly stateFilePath: string;
  private readonly logFilePath: string;
  private readonly requestedHttpPort?: number;
  private readonly disableHttp: boolean;
  private readonly httpBindHost: string;
  private readonly watchFilesEnabled: boolean;
  private readonly pollGitIntervalMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly credentialResolver?: AutomationCredentialResolver;
  private readonly secretVault: AutomationSecretVault;
  private readonly customProvider?: BaseLLMProvider;
  private readonly localOnlyMode: boolean;
  private readonly nowFn: () => number;
  private readonly logger?: (line: string) => void;

  private engine: AgentCoreEngine | null = null;
  private store: SqliteAutomationStore | null = null;
  private service: AutomationService | null = null;
  private httpServer: http.Server | null = null;
  private actualHttpPort?: number;

  private running = false;
  private startedAt?: number;
  private lastHeartbeatAt?: number;

  private readonly watchers = new Map<string, fs.FSWatcher>();
  private readonly pendingFileChanges = new Map<string, Set<string>>();
  private readonly debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly gitRefSnapshots = new Map<string, Map<string, string>>();
  private gitPollTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private gitPollInFlight = false;

  private readonly stats: AutomationDaemonStatus['stats'] = {
    triggersReceived: 0,
    runsExecuted: 0,
    runsSkippedByGate: 0,
    triggersDeduplicated: 0,
    triggersCooldownSkipped: 0,
    signatureFailures: 0,
    estimatedSavedCostUsd: 0,
  };

  constructor(options: AutomationDaemonOptions = {}) {
    this.workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd());
    this.dbPath = path.resolve(options.dbPath ?? getDefaultAutomationDbPath());
    this.stateFilePath = path.resolve(
      options.stateFilePath ?? getDefaultDaemonStateFilePath(),
    );
    this.logFilePath = path.resolve(
      options.logFilePath ?? getDefaultDaemonLogFilePath(),
    );
    this.requestedHttpPort = options.httpPort;
    this.disableHttp = Boolean(options.disableHttp);
    this.httpBindHost = options.httpBindHost?.trim() || '127.0.0.1';
    this.watchFilesEnabled = options.watchFiles ?? true;
    this.pollGitIntervalMs =
      options.pollGitIntervalMs !== undefined
        ? Math.max(0, Math.round(options.pollGitIntervalMs))
        : DEFAULT_GIT_POLL_INTERVAL_MS;
    this.heartbeatIntervalMs =
      options.heartbeatIntervalMs !== undefined
        ? Math.max(0, Math.round(options.heartbeatIntervalMs))
        : DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.credentialResolver = options.credentialResolver;
    this.secretVault = options.secretVault ?? new InMemoryAutomationSecretVault();
    this.customProvider = options.customProvider;
    this.localOnlyMode = Boolean(options.localOnlyMode);
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.logger = options.logger;
  }

  private log(level: 'INFO' | 'WARN' | 'ERROR', message: string): void {
    const safeMsg = redactSecrets(message).text;
    const line = `[${new Date(this.nowFn()).toISOString()}] [${level}] ${safeMsg}`;
    try {
      fs.mkdirSync(path.dirname(this.logFilePath), { recursive: true });
      fs.appendFileSync(this.logFilePath, `${line}\n`, 'utf8');
    } catch {
      // Best-effort file logging
    }
    this.logger?.(line);
  }

  public getStatus(): AutomationDaemonStatus {
    const now = this.nowFn();
    const automations = this.store ? this.store.list({ runLimit: 0 }) : [];
    const armedAutomations = automations.filter((a) => a.enabled).length;
    const watchedWorkspaces = Array.from(this.watchers.keys());

    return {
      running: this.running,
      ...(this.running ? { pid: process.pid } : {}),
      ...(this.startedAt !== undefined ? { startedAt: this.startedAt } : {}),
      ...(this.running && this.startedAt !== undefined
        ? { uptimeMs: Math.max(0, now - this.startedAt) }
        : {}),
      workspaceRoot: this.workspaceRoot,
      dbPath: this.dbPath,
      logPath: this.logFilePath,
      stateFilePath: this.stateFilePath,
      ...(this.actualHttpPort !== undefined ? { httpPort: this.actualHttpPort } : {}),
      ...(this.actualHttpPort !== undefined ? { httpBindHost: this.httpBindHost } : {}),
      armedAutomations,
      watchedWorkspaces,
      ...(this.lastHeartbeatAt !== undefined
        ? { lastHeartbeatAt: this.lastHeartbeatAt }
        : {}),
      stats: { ...this.stats },
      selfHostedNote: SELF_HOSTED_NOTE,
    };
  }

  public getService(): AutomationService {
    if (!this.service) {
      throw new Error('AutomationDaemon has not been started');
    }
    return this.service;
  }

  public getStore(): SqliteAutomationStore {
    if (!this.store) {
      throw new Error('AutomationDaemon has not been started');
    }
    return this.store;
  }

  public getEngine(): AgentCoreEngine {
    if (!this.engine) {
      throw new Error('AutomationDaemon has not been started');
    }
    return this.engine;
  }

  private persistStateFile(): void {
    try {
      writeAtomicJson(this.stateFilePath, this.getStatus());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log('WARN', `Failed to persist daemon state file: ${msg}`);
    }
  }

  public async start(): Promise<AutomationDaemonStatus> {
    if (this.running) {
      return this.getStatus();
    }

    this.startedAt = this.nowFn();
    this.lastHeartbeatAt = this.startedAt;

    this.engine = new AgentCoreEngine({
      workspaceRoot: this.workspaceRoot,
      defaultProvider: 'ollama',
      gitCheckpointEnabled: true,
      autoTestEnabled: false,
      experienceLearningEnabled: false,
      localOnlyMode: this.localOnlyMode,
    });

    this.store = new SqliteAutomationStore({
      dbPath: this.dbPath,
    });

    const effectiveResolver: AutomationCredentialResolver | undefined =
      this.customProvider
        ? () => ({ customProvider: this.customProvider })
        : this.credentialResolver;

    this.service = new AutomationService({
      engine: this.engine,
      store: this.store,
      secretVault: this.secretVault,
      credentialResolver: effectiveResolver,
      nowFn: this.nowFn,
    });

    this.service.on('automation:trigger:event', (record: AutomationTriggerAuditRecord) => {
      this.stats.triggersReceived += 1;
      if (record.outcome === 'deduplicated') {
        this.stats.triggersDeduplicated += 1;
      } else if (record.outcome === 'cooldown_skipped') {
        this.stats.triggersCooldownSkipped += 1;
      } else if (record.outcome === 'signature_failed') {
        this.stats.signatureFailures += 1;
      }
      this.log(
        record.outcome === 'signature_failed' ? 'WARN' : 'INFO',
        `Trigger ${record.kind} (${record.source}) -> ${record.outcome} [auto=${record.automationId ?? 'none'}]: ${record.reason}`,
      );
      this.persistStateFile();
    });

    this.service.on(
      'automation:run:completed',
      (payload: { automationId: string; run: AutomationRunRecord }) => {
        if (payload.run.status === 'skipped') {
          this.stats.runsSkippedByGate += 1;
          const saved = payload.run.conditionEvaluation?.estimatedSavedCostUsd ?? 0;
          this.stats.estimatedSavedCostUsd = roundUsd(
            this.stats.estimatedSavedCostUsd + saved,
          );
          this.log(
            'INFO',
            `Run ${payload.run.id} skipped by condition gate [auto=${payload.automationId}]: ${payload.run.conditionEvaluation?.reason ?? ''}`,
          );
        } else {
          this.stats.runsExecuted += 1;
          this.log(
            payload.run.status === 'succeeded' ? 'INFO' : 'WARN',
            `Run ${payload.run.id} finished (${payload.run.status}) [auto=${payload.automationId}]`,
          );
        }
        this.persistStateFile();
      },
    );

    this.service.on('automation:updated', () => {
      if (this.running) {
        this.refreshWatchers();
        this.persistStateFile();
      }
    });

    this.service.on('automation:deleted', () => {
      if (this.running) {
        this.refreshWatchers();
        this.persistStateFile();
      }
    });

    this.service.initialize();
    this.running = true;

    if (!this.disableHttp && this.requestedHttpPort !== undefined) {
      await this.startHttpServer(this.requestedHttpPort);
    }

    this.refreshWatchers();

    if (this.pollGitIntervalMs > 0) {
      await this.seedGitRefSnapshots();
      this.gitPollTimer = setInterval(() => {
        void this.pollGitRefsNow();
      }, this.pollGitIntervalMs);
      this.gitPollTimer.unref?.();
    }

    if (this.heartbeatIntervalMs > 0) {
      this.heartbeatTimer = setInterval(() => {
        this.lastHeartbeatAt = this.nowFn();
        this.persistStateFile();
      }, this.heartbeatIntervalMs);
      this.heartbeatTimer.unref?.();
    }

    this.persistStateFile();
    this.log(
      'INFO',
      `AutomationDaemon started (pid=${process.pid}, workspace=${this.workspaceRoot}, db=${this.dbPath}${this.actualHttpPort !== undefined ? `, http=${this.httpBindHost}:${this.actualHttpPort}` : ''})`,
    );
    return this.getStatus();
  }

  private collectWatchedFileRoots(): string[] {
    if (!this.store || !this.watchFilesEnabled) return [];
    const roots = new Set<string>();
    const automations = this.store.list({ runLimit: 0 });
    for (const def of automations) {
      if (!def.enabled || !def.triggers?.enabled) continue;
      if (def.triggers.kinds.includes('file_change')) {
        const resolved = path.resolve(def.workspaceRoot);
        if (fs.existsSync(resolved)) {
          roots.add(resolved);
        }
      }
    }
    return Array.from(roots);
  }

  private collectGitMonitoredRoots(): string[] {
    if (!this.store) return [];
    const roots = new Set<string>();
    const automations = this.store.list({ runLimit: 0 });
    for (const def of automations) {
      if (!def.enabled || !def.triggers?.enabled) continue;
      if (def.triggers.kinds.includes('git_push')) {
        const resolved = path.resolve(def.workspaceRoot);
        if (fs.existsSync(resolved)) {
          roots.add(resolved);
        }
      }
    }
    return Array.from(roots);
  }

  public refreshWatchers(): void {
    if (!this.running) return;
    const desired = new Set(this.collectWatchedFileRoots());

    for (const [root, watcher] of this.watchers.entries()) {
      if (!desired.has(root)) {
        try {
          watcher.close();
        } catch {
          // ignore
        }
        this.watchers.delete(root);
        const timer = this.debounceTimers.get(root);
        if (timer) {
          clearTimeout(timer);
          this.debounceTimers.delete(root);
        }
        this.pendingFileChanges.delete(root);
      }
    }

    for (const root of desired) {
      if (this.watchers.has(root)) continue;
      try {
        const watcher = this.createWatcherForRoot(root);
        this.watchers.set(root, watcher);
        this.log('INFO', `Watching workspace for file_change events: ${root}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log('WARN', `Failed to watch workspace '${root}': ${msg}`);
      }
    }
  }

  private createWatcherForRoot(root: string): fs.FSWatcher {
    const onFsEvent = (_eventType: string, filename: string | Buffer | null) => {
      if (!this.running || !filename) return;
      const rel = String(filename).replace(/\\/g, '/').replace(/^\.\//, '');
      if (shouldIgnoreWatchedRelativePath(rel)) return;

      let set = this.pendingFileChanges.get(root);
      if (!set) {
        set = new Set<string>();
        this.pendingFileChanges.set(root, set);
      }
      set.add(rel);

      const existingTimer = this.debounceTimers.get(root);
      if (existingTimer) {
        clearTimeout(existingTimer);
      }
      const timer = setTimeout(() => {
        this.debounceTimers.delete(root);
        const files = Array.from(this.pendingFileChanges.get(root) ?? []);
        this.pendingFileChanges.delete(root);
        if (files.length === 0 || !this.service || !this.running) return;
        const event: AutomationInboundEvent = {
          kind: 'file_change',
          source: 'fs_watch',
          changedFiles: files,
          payloadSummary: `Detected ${files.length} changed file(s) in workspace`,
          receivedAt: this.nowFn(),
        };
        void this.service.dispatchEventTrigger(event, {
          workspaceRoot: root,
          customProvider: this.customProvider,
        });
      }, FILE_WATCH_DEBOUNCE_MS);
      timer.unref?.();
      this.debounceTimers.set(root, timer);
    };

    try {
      return fs.watch(root, { recursive: true }, onFsEvent);
    } catch {
      return fs.watch(root, { recursive: false }, onFsEvent);
    }
  }

  private async readGitRefs(root: string): Promise<Map<string, string> | null> {
    try {
      const inside = await runGitCommand(
        ['rev-parse', '--is-inside-work-tree'],
        root,
      );
      if (inside !== 'true') return null;
      const out = await runGitCommand(
        ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/remotes'],
        root,
      );
      const map = new Map<string, string>();
      if (out) {
        for (const line of out.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const spaceIdx = trimmed.indexOf(' ');
          if (spaceIdx <= 0) continue;
          const ref = trimmed.slice(0, spaceIdx).trim();
          const sha = trimmed.slice(spaceIdx + 1).trim();
          if (ref && sha) {
            map.set(ref, sha);
          }
        }
      }
      return map;
    } catch {
      return null;
    }
  }

  private async seedGitRefSnapshots(): Promise<void> {
    const roots = this.collectGitMonitoredRoots();
    for (const root of roots) {
      const refs = await this.readGitRefs(root);
      if (refs) {
        this.gitRefSnapshots.set(root, refs);
      }
    }
  }

  public async pollGitRefsNow(): Promise<void> {
    if (!this.running || !this.service || this.gitPollInFlight) return;
    this.gitPollInFlight = true;
    try {
      const roots = this.collectGitMonitoredRoots();
      for (const root of roots) {
        const current = await this.readGitRefs(root);
        if (!current) continue;
        const previous = this.gitRefSnapshots.get(root);
        if (!previous) {
          this.gitRefSnapshots.set(root, current);
          continue;
        }

        for (const [ref, newSha] of current.entries()) {
          const oldSha = previous.get(ref);
          if (oldSha === newSha) continue;

          let changedFiles: string[] = [];
          if (oldSha) {
            try {
              const diffOut = await runGitCommand(
                ['diff', '--name-only', oldSha, newSha],
                root,
              );
              changedFiles = diffOut
                .split(/\r?\n/)
                .map((s) => s.trim().replace(/\\/g, '/'))
                .filter((s) => s.length > 0 && !shouldIgnoreWatchedRelativePath(s));
            } catch {
              changedFiles = [];
            }
          }

          const branch = ref
            .replace(/^refs\/heads\//, '')
            .replace(/^refs\/remotes\/[^/]+\//, '');
          const event: AutomationInboundEvent = {
            kind: 'git_push',
            source: 'git_ref_poll',
            ref,
            branch,
            ...(oldSha ? { beforeSha: oldSha } : {}),
            commitSha: newSha,
            ...(changedFiles.length > 0 ? { changedFiles } : {}),
            payloadSummary: `Git ref ${ref} updated to ${newSha.slice(0, 12)}`,
            receivedAt: this.nowFn(),
          };
          await this.service.dispatchEventTrigger(event, {
            workspaceRoot: root,
            customProvider: this.customProvider,
          });
        }

        this.gitRefSnapshots.set(root, current);
      }
    } finally {
      this.gitPollInFlight = false;
    }
  }

  private async startHttpServer(port: number): Promise<void> {
    const server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          this.actualHttpPort = addr.port;
        }
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, this.httpBindHost);
    });
    this.httpServer = server;
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const urlPath = (req.url ?? '/').split('?')[0] ?? '/';

    const sendJson = (status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(body));
    };

    if (method === 'GET' && (urlPath === '/health' || urlPath === '/status')) {
      sendJson(200, this.getStatus());
      return;
    }

    const inboundMatch = /^\/inbound\/([^/]+)$/.exec(urlPath);
    if (method === 'POST' && inboundMatch && this.service) {
      const automationId = decodeURIComponent(inboundMatch[1]!);
      try {
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const chunk of req) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
          total += buf.length;
          if (total > MAX_INBOUND_BODY_BYTES) {
            sendJson(413, { accepted: false, error: 'Payload too large' });
            return;
          }
          chunks.push(buf);
        }
        const rawBody = Buffer.concat(chunks);
        const result = await this.service.handleInboundWebhook({
          automationId,
          rawBody,
          headers: req.headers,
          remoteIp: req.socket.remoteAddress,
        });
        sendJson(result.statusCode, {
          accepted: result.accepted,
          outcome: result.outcome,
          auditRecord: result.auditRecord,
          ...(result.run ? { runId: result.run.id, runStatus: result.run.status } : {}),
          ...(result.error ? { error: result.error } : {}),
        });
      } catch (err) {
        const msg = redactSecrets(err instanceof Error ? err.message : String(err)).text;
        sendJson(500, { accepted: false, error: msg });
      }
      return;
    }

    sendJson(404, { error: 'Not found' });
  }

  public async stop(): Promise<AutomationDaemonStatus> {
    if (!this.running && !this.store && !this.engine) {
      return this.getStatus();
    }

    this.running = false;
    this.log('INFO', 'Stopping AutomationDaemon...');

    if (this.gitPollTimer) {
      clearInterval(this.gitPollTimer);
      this.gitPollTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    this.pendingFileChanges.clear();

    for (const watcher of this.watchers.values()) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
    this.watchers.clear();

    if (this.httpServer) {
      const srv = this.httpServer;
      this.httpServer = null;
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
      });
      this.actualHttpPort = undefined;
    }

    if (this.service) {
      this.service.dispose();
      this.service = null;
    }

    if (this.engine) {
      await this.engine.dispose().catch(() => {});
      this.engine = null;
    }

    this.lastHeartbeatAt = this.nowFn();
    this.persistStateFile();

    if (this.store) {
      this.store.close();
      this.store = null;
    }

    this.log('INFO', 'AutomationDaemon stopped cleanly.');
    return this.getStatus();
  }
}
