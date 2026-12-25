import { DatabaseSync } from 'node:sqlite';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as os from 'node:os';
import {
  DEFAULT_DECISION_RECENT_EVENTS_LIMIT,
  MAX_DECISION_RECENT_EVENTS_LIMIT,
  buildDecisionStatsSnapshot,
  isDecisionCallOutcome,
  isDecisionErrorType,
  isDecisionProviderType,
  isDecisionStatFeature,
  normalizeAgentMode,
  type ChatSession,
  type ChatMessage,
  type DecisionCallEvent,
  type DecisionCallEventInput,
  type DecisionModelStatsBucket,
  type DecisionStatsPersistenceAdapter,
  type DecisionStatsSnapshot,
  type SubagentStatus,
  type SwarmBoardState,
  type SwarmChannelInfo,
  type SwarmMemberInfo,
  type SwarmMessage,
  type SwarmMessageKind,
  type SwarmPersistenceAdapter,
  type SwarmPlanOverview,
  type SwarmScreenshot,
  type SwarmWorkspaceMode,
  type WorkspaceFolder,
  type LLMProviderType,
} from '@harni/types';
import { SecurityService } from './securityService.js';

export interface DBServiceOptions {
  dbPath?: string;
  securityService?: SecurityService;
}

interface MessageRow {
  id: string;
  session_id: string;
  role: string;
  content: string;
  thinking: string | null;
  tool_calls: string | null;
  tool_call_id: string | null;
  tool_result: string | null;
  timestamp: number;
}

export class DBService implements SwarmPersistenceAdapter, DecisionStatsPersistenceAdapter {
  private db: DatabaseSync;
  private dbPath: string;
  private security: SecurityService;
  private transactionDepth = 0;

  constructor(options: DBServiceOptions = {}) {
    const harniDir = path.join(os.homedir(), '.harni');
    const defaultPath =
      process.env.HARNI_DB_PATH ||
      path.join(harniDir, 'harni.db');
    this.dbPath = path.resolve(options.dbPath || defaultPath);
    this.security = options.securityService || SecurityService.getInstance();

    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    this.db = new DatabaseSync(this.dbPath);
    this.initDatabase();
  }

  public getPath(): string {
    return this.dbPath;
  }

  public getDatabase(): DatabaseSync {
    return this.db;
  }

  private initDatabase(): void {
    // Enable WAL mode for better concurrency and foreign keys support
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA synchronous = NORMAL;');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT,
        created_at INTEGER NOT NULL,
        is_collapsed INTEGER DEFAULT 0,
        sort_order INTEGER DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        folder_id TEXT,
        title TEXT NOT NULL,
        mode TEXT NOT NULL,
        provider TEXT,
        model TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY(folder_id) REFERENCES folders(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        thinking TEXT,
        tool_calls TEXT,
        tool_call_id TEXT,
        tool_result TEXT,
        timestamp INTEGER NOT NULL,
        FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS credentials (
        provider TEXT PRIMARY KEY,
        encrypted_key TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_folder_id ON sessions(folder_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_created_at ON sessions(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_session_id ON messages(session_id, timestamp ASC);

      CREATE TABLE IF NOT EXISTS swarm_boards (
        session_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        head_seq INTEGER NOT NULL,
        plan_json TEXT,
        stall_monitor_enabled INTEGER,
        last_activity_at INTEGER,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS swarm_members (
        session_id TEXT NOT NULL,
        name TEXT NOT NULL,
        subagent_id TEXT NOT NULL,
        role TEXT NOT NULL,
        type_name TEXT NOT NULL,
        model TEXT,
        status TEXT NOT NULL,
        added_by TEXT NOT NULL,
        workspace_isolation TEXT,
        forked_from TEXT,
        channels_json TEXT,
        waiting_since_seq INTEGER,
        wait_mentions_only INTEGER,
        wait_reason TEXT,
        worktree_path TEXT,
        worktree_branch TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, name)
      );

      CREATE TABLE IF NOT EXISTS swarm_channels (
        session_id TEXT NOT NULL,
        name TEXT NOT NULL,
        topic TEXT,
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        archived INTEGER DEFAULT 0,
        members_json TEXT NOT NULL,
        PRIMARY KEY (session_id, name)
      );

      CREATE TABLE IF NOT EXISTS swarm_messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        channel TEXT NOT NULL,
        sender TEXT NOT NULL,
        sender_subagent_id TEXT,
        content TEXT NOT NULL,
        mentions_json TEXT NOT NULL,
        kind TEXT,
        screenshots_json TEXT,
        timestamp INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_swarm_messages_session_seq ON swarm_messages(session_id, seq ASC);

      CREATE TABLE IF NOT EXISTS decision_stats (
        feature TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        success_count INTEGER NOT NULL DEFAULT 0,
        fallback_count INTEGER NOT NULL DEFAULT 0,
        failure_count INTEGER NOT NULL DEFAULT 0,
        total_latency_ms INTEGER NOT NULL DEFAULT 0,
        last_success_at INTEGER,
        last_fallback_at INTEGER,
        last_failure_at INTEGER,
        last_error_type TEXT,
        last_error_message TEXT,
        last_event_at INTEGER NOT NULL,
        PRIMARY KEY (feature, provider, model)
      );

      CREATE TABLE IF NOT EXISTS decision_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        feature TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        outcome TEXT NOT NULL,
        latency_ms INTEGER NOT NULL,
        confidence REAL,
        error_type TEXT,
        error_message TEXT,
        detail TEXT,
        timestamp INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_decision_events_timestamp
        ON decision_events(timestamp DESC, id DESC);
    `);

    try {
      this.db.exec('ALTER TABLE sessions ADD COLUMN pinned INTEGER DEFAULT 0;');
    } catch {
      // Column already exists
    }
  }

  // --- Folders CRUD ---

  public getFolders(): WorkspaceFolder[] {
    const stmt = this.db.prepare(
      'SELECT id, name, path, created_at, is_collapsed, sort_order FROM folders ORDER BY sort_order ASC, created_at ASC',
    );
    const rows = stmt.all() as Array<{
      id: string;
      name: string;
      path: string | null;
      created_at: number;
      is_collapsed: number;
      sort_order: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      path: r.path || undefined,
      createdAt: r.created_at,
      isCollapsed: Boolean(r.is_collapsed),
      sortOrder: r.sort_order,
    }));
  }

  public saveFolder(folder: WorkspaceFolder): void {
    const stmt = this.db.prepare(`
      INSERT INTO folders (id, name, path, created_at, is_collapsed, sort_order)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        path = excluded.path,
        is_collapsed = excluded.is_collapsed,
        sort_order = excluded.sort_order;
    `);

    stmt.run(
      folder.id,
      folder.name,
      folder.path || null,
      folder.createdAt || Date.now(),
      folder.isCollapsed ? 1 : 0,
      folder.sortOrder || 0,
    );
  }

  public saveFolders(folders: WorkspaceFolder[]): void {
    this.runInTransaction(() => {
      const stmt = this.db.prepare(`
        INSERT INTO folders (id, name, path, created_at, is_collapsed, sort_order)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          path = excluded.path,
          is_collapsed = excluded.is_collapsed,
          sort_order = excluded.sort_order;
      `);

      for (const folder of folders) {
        stmt.run(
          folder.id,
          folder.name,
          folder.path || null,
          folder.createdAt || Date.now(),
          folder.isCollapsed ? 1 : 0,
          folder.sortOrder || 0,
        );
      }
    });
  }

  public deleteFolder(folderId: string, fallbackFolderId?: string): void {
    this.runInTransaction(() => {
      if (fallbackFolderId) {
        const updateStmt = this.db.prepare('UPDATE sessions SET folder_id = ? WHERE folder_id = ?');
        updateStmt.run(fallbackFolderId, folderId);
      }
      const stmt = this.db.prepare('DELETE FROM folders WHERE id = ?');
      stmt.run(folderId);
    });
  }

  // --- Sessions CRUD ---

  public getSessions(options: { includeMessages?: boolean } = {}): ChatSession[] {
    const stmt = this.db.prepare(`
      SELECT 
        s.id, s.folder_id, s.title, s.mode, s.provider, s.model, s.pinned, s.created_at, s.updated_at,
        COUNT(m.id) as message_count
      FROM sessions s
      LEFT JOIN messages m ON s.id = m.session_id
      GROUP BY s.id
      ORDER BY s.created_at DESC
    `);
    const rows = stmt.all() as Array<{
      id: string;
      folder_id: string | null;
      title: string;
      mode: string;
      provider: string | null;
      model: string | null;
      pinned: number | null;
      created_at: number;
      updated_at: number;
      message_count: number;
    }>;

    let messagesBySession: Map<string, ChatMessage[]> | undefined;
    if (options.includeMessages && rows.length > 0) {
      messagesBySession = new Map();
      const allMsgsStmt = this.db.prepare(
        'SELECT id, session_id, role, content, thinking, tool_calls, tool_call_id, tool_result, timestamp FROM messages ORDER BY timestamp ASC',
      );
      const msgRows = allMsgsStmt.all() as unknown as MessageRow[];
      for (const m of msgRows) {
        const chatMsg = this.mapMessageRow(m);
        let list = messagesBySession.get(m.session_id);
        if (!list) {
          list = [];
          messagesBySession.set(m.session_id, list);
        }
        list.push(chatMsg);
      }
    }

    return rows.map((r) => {
      const messages = options.includeMessages
        ? (messagesBySession?.get(r.id) || [])
        : undefined;

      return {
        id: r.id,
        folderId: r.folder_id || undefined,
        title: r.title,
        mode: normalizeAgentMode(r.mode),
        provider: (r.provider as LLMProviderType) || undefined,
        model: r.model || undefined,
        pinned: Boolean(r.pinned),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        messageCount: Number(r.message_count || 0),
        messages,
      };
    });
  }

  public getSession(sessionId: string): ChatSession | null {
    const stmt = this.db.prepare(
      'SELECT id, folder_id, title, mode, provider, model, pinned, created_at, updated_at FROM sessions WHERE id = ?',
    );
    const row = stmt.get(sessionId) as
      | {
          id: string;
          folder_id: string | null;
          title: string;
          mode: string;
          provider: string | null;
          model: string | null;
          pinned: number | null;
          created_at: number;
          updated_at: number;
        }
      | undefined;

    if (!row) return null;

    const messages = this.getMessages(sessionId);

    return {
      id: row.id,
      folderId: row.folder_id || undefined,
      title: row.title,
      mode: normalizeAgentMode(row.mode),
      provider: (row.provider as LLMProviderType) || undefined,
      model: row.model || undefined,
      pinned: Boolean(row.pinned),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messageCount: messages.length,
      messages,
    };
  }

  public saveSession(session: ChatSession, saveMessages = true): void {
    this.runInTransaction(() => {
      const stmt = this.db.prepare(`
        INSERT INTO sessions (id, folder_id, title, mode, provider, model, pinned, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          folder_id = excluded.folder_id,
          title = excluded.title,
          mode = excluded.mode,
          provider = excluded.provider,
          model = excluded.model,
          pinned = excluded.pinned,
          updated_at = excluded.updated_at;
      `);

      const now = Date.now();
      stmt.run(
        session.id,
        session.folderId || null,
        session.title || 'Conversation',
        normalizeAgentMode(session.mode),
        session.provider || null,
        session.model || null,
        session.pinned ? 1 : 0,
        session.createdAt || now,
        session.updatedAt || now,
      );

      if (saveMessages && Array.isArray(session.messages)) {
        this.saveMessages(session.id, session.messages);
      }
    });
  }

  public saveSessions(sessions: ChatSession[]): void {
    this.runInTransaction(() => {
      for (const session of sessions) {
        this.saveSession(session, true);
      }
    });
  }

  public deleteSession(sessionId: string): void {
    this.runInTransaction(() => {
      const delMsgStmt = this.db.prepare('DELETE FROM messages WHERE session_id = ?');
      delMsgStmt.run(sessionId);
      this.deleteSwarmBoard(sessionId);
      const stmt = this.db.prepare('DELETE FROM sessions WHERE id = ?');
      stmt.run(sessionId);
    });
  }

  private toChatRole(role: string): ChatMessage['role'] {
    if (role === 'user' || role === 'assistant' || role === 'system' || role === 'tool') {
      return role;
    }
    return 'user';
  }

  private mapMessageRow(r: MessageRow): ChatMessage {
    let toolCalls: ChatMessage['toolCalls'] = undefined;
    let toolResult: ChatMessage['toolResult'] = undefined;

    if (r.tool_calls) {
      try {
        toolCalls = JSON.parse(r.tool_calls) as ChatMessage['toolCalls'];
      } catch {}
    }

    if (r.tool_result) {
      try {
        toolResult = JSON.parse(r.tool_result) as ChatMessage['toolResult'];
      } catch {}
    }

    return {
      id: r.id,
      role: this.toChatRole(r.role),
      content: r.content,
      thinking: r.thinking || undefined,
      toolCalls,
      toolCallId: r.tool_call_id || undefined,
      toolResult,
      timestamp: r.timestamp,
    };
  }

  public getMessages(sessionId: string): ChatMessage[] {
    const stmt = this.db.prepare(
      'SELECT id, session_id, role, content, thinking, tool_calls, tool_call_id, tool_result, timestamp FROM messages WHERE session_id = ? ORDER BY timestamp ASC',
    );
    const rows = stmt.all(sessionId) as unknown as MessageRow[];
    return rows.map((r) => this.mapMessageRow(r));
  }

  private runInTransaction<T>(fn: () => T): T {
    const depth = this.transactionDepth;
    if (depth === 0) {
      this.db.exec('BEGIN IMMEDIATE');
    } else {
      this.db.exec(`SAVEPOINT harni_sp_${depth}`);
    }
    this.transactionDepth++;
    try {
      const result = fn();
      if (depth === 0) {
        this.db.exec('COMMIT');
      } else {
        this.db.exec(`RELEASE harni_sp_${depth}`);
      }
      return result;
    } catch (err) {
      try {
        if (depth === 0) {
          this.db.exec('ROLLBACK');
        } else {
          this.db.exec(`ROLLBACK TO harni_sp_${depth}`);
          this.db.exec(`RELEASE harni_sp_${depth}`);
        }
      } catch {
        // Ignore rollback failure when transaction is already aborted
      }
      throw err;
    } finally {
      this.transactionDepth--;
    }
  }

  public saveMessages(sessionId: string, messages: ChatMessage[]): void {
    this.runInTransaction(() => {
      // Delete existing messages and re-insert atomically
      this.clearSessionMessages(sessionId);

      const stmt = this.db.prepare(`
        INSERT INTO messages (id, session_id, role, content, thinking, tool_calls, tool_call_id, tool_result, timestamp)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const msg of messages) {
        stmt.run(
          msg.id || `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          sessionId,
          msg.role || 'user',
          msg.content || '',
          msg.thinking || null,
          msg.toolCalls ? JSON.stringify(msg.toolCalls) : null,
          msg.toolCallId || null,
          msg.toolResult ? JSON.stringify(msg.toolResult) : null,
          msg.timestamp || Date.now(),
        );
      }

      // Update session updatedAt timestamp
      const updateSessionStmt = this.db.prepare(
        'UPDATE sessions SET updated_at = ? WHERE id = ?',
      );
      updateSessionStmt.run(Date.now(), sessionId);
    });
  }

  public appendMessage(sessionId: string, msg: ChatMessage): void {
    this.runInTransaction(() => {
      const stmt = this.db.prepare(`
        INSERT INTO messages (id, session_id, role, content, thinking, tool_calls, tool_call_id, tool_result, timestamp)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          content = excluded.content,
          thinking = excluded.thinking,
          tool_calls = excluded.tool_calls,
          tool_call_id = excluded.tool_call_id,
          tool_result = excluded.tool_result,
          timestamp = excluded.timestamp;
      `);

      stmt.run(
        msg.id || `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        sessionId,
        msg.role || 'user',
        msg.content || '',
        msg.thinking || null,
        msg.toolCalls ? JSON.stringify(msg.toolCalls) : null,
        msg.toolCallId || null,
        msg.toolResult ? JSON.stringify(msg.toolResult) : null,
        msg.timestamp || Date.now(),
      );

      const updateSessionStmt = this.db.prepare(
        'UPDATE sessions SET updated_at = ? WHERE id = ?',
      );
      updateSessionStmt.run(Date.now(), sessionId);
    });
  }

  public clearSessionMessages(sessionId: string): void {
    const stmt = this.db.prepare('DELETE FROM messages WHERE session_id = ?');
    stmt.run(sessionId);
  }

  // --- Settings Key-Value Store ---

  public getSetting(key: string): string | null {
    const stmt = this.db.prepare('SELECT value FROM settings WHERE key = ?');
    const row = stmt.get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  public setSetting(key: string, value: string): void {
    const stmt = this.db.prepare(`
      INSERT INTO settings (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at;
    `);
    stmt.run(key, value, Date.now());
  }

  public getSettings(): Record<string, string> {
    const stmt = this.db.prepare('SELECT key, value FROM settings');
    const rows = stmt.all() as Array<{ key: string; value: string }>;
    const result: Record<string, string> = {};
    for (const r of rows) {
      result[r.key] = r.value;
    }
    return result;
  }

  public saveSettings(settings: Record<string, string>): void {
    this.runInTransaction(() => {
      const stmt = this.db.prepare(`
        INSERT INTO settings (key, value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = excluded.updated_at;
      `);
      const now = Date.now();
      for (const [k, v] of Object.entries(settings)) {
        if (typeof v === 'string') {
          stmt.run(k, v, now);
        }
      }
    });
  }

  // --- Encrypted Credentials Vault (AES-256-GCM) ---

  public getSecurityService(): SecurityService {
    return this.security;
  }

  /**
   * Sets and securely encrypts an API Key for a given LLM provider in SQLite
   */
  public setApiKey(provider: string, plainApiKey: string): void {
    const trimmed = plainApiKey.trim();
    if (!trimmed) {
      this.deleteApiKey(provider);
      return;
    }

    const encrypted = this.security.encrypt(trimmed);
    const stmt = this.db.prepare(`
      INSERT INTO credentials (provider, encrypted_key, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(provider) DO UPDATE SET
        encrypted_key = excluded.encrypted_key,
        updated_at = excluded.updated_at;
    `);
    stmt.run(provider, encrypted, Date.now());
  }

  private updateMigratedCredential(provider: string, migratedCipherText: string): void {
    const stmt = this.db.prepare(
      'UPDATE credentials SET encrypted_key = ?, updated_at = ? WHERE provider = ?',
    );
    stmt.run(migratedCipherText, Date.now(), provider);
  }

  /**
   * Retrieves and decrypts the API Key for a provider.
   * Falls back to environment variable if not found in database.
   */
  public getApiKey(provider: string, options: { oauthFallback?: boolean } = {}): string | null {
    const { oauthFallback = true } = options;
    const stmt = this.db.prepare('SELECT encrypted_key FROM credentials WHERE provider = ?');
    const row = stmt.get(provider) as { encrypted_key: string } | undefined;

    if (row && row.encrypted_key) {
      try {
        const { plainText, migratedCipherText } = this.security.decryptAndMigrate(row.encrypted_key);
        if (migratedCipherText) {
          try {
            this.updateMigratedCredential(provider, migratedCipherText);
          } catch (migrateErr) {
            console.warn(`[DBService] Failed to persist migrated API key for ${provider}:`, migrateErr);
          }
        }
        if (plainText && plainText.trim()) {
          return plainText.trim();
        }
      } catch (err) {
        console.warn(`[DBService] Failed to decrypt API key for provider ${provider}:`, err);
      }
    }

    // Fall back to a Claude (Pro/Max) subscription OAuth token when no direct key is set.
    if (oauthFallback && provider === 'anthropic') {
      const payload = this.getOAuthPayload('anthropic');
      const token = payload?.accessToken || payload?.access_token;
      if (token) {
        return String(token);
      }
    }

    if (oauthFallback && provider === 'openai') {
      const payload = this.getOAuthPayload('openai');
      if (payload?.accessToken) return String(payload.accessToken);
    }

    // Fallback to environment variables
    switch (provider) {
      case 'cline':
        return process.env.CLINE_API_KEY || null;
      case 'anthropic':
        return process.env.ANTHROPIC_API_KEY || null;
      case 'openai':
        return process.env.OPENAI_API_KEY || null;
      case 'antigravity':
        return process.env.ANTIGRAVITY_AUTH_TOKEN || null;
      case 'openrouter':
        return process.env.OPENROUTER_API_KEY || null;
      case 'opencode':
        return process.env.OPENCODE_API_KEY || null;
      case 'custom':
        return process.env.CUSTOM_API_KEY || null;
      default: {
        const envKey = `${provider.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`;
        return process.env[envKey] || null;
      }
    }
  }

  /**
   * Retrieves a stored OAuth payload (JSON blob) for a provider's `<provider>-oauth`
   * credential slot (e.g. `anthropic-oauth`). Returns null if absent or unparseable.
   */
  public getOAuthPayload(provider: string): {
    accessToken?: string;
    refreshToken?: string;
    email?: string;
    organization?: string;
    plan?: string;
    expiresAt?: number;
    authenticatedAt?: number;
    accountId?: string;
    [key: string]: unknown;
  } | null {
    const credentialKey = `${provider}-oauth`;
    const stmt = this.db.prepare('SELECT encrypted_key FROM credentials WHERE provider = ?');
    const row = stmt.get(credentialKey) as { encrypted_key: string } | undefined;
    if (!row || !row.encrypted_key) return null;
    try {
      const { plainText, migratedCipherText } = this.security.decryptAndMigrate(row.encrypted_key);
      if (migratedCipherText) {
        try {
          this.updateMigratedCredential(credentialKey, migratedCipherText);
        } catch (migrateErr) {
          console.warn(`[DBService] Failed to persist migrated OAuth payload for ${provider}:`, migrateErr);
        }
      }
      const parsed = JSON.parse(plainText);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (err) {
      console.warn(`[DBService] Failed to decode OAuth payload for ${provider}:`, err);
      return null;
    }
  }

  /**
   * Returns safe, masked status for all supported and dynamically configured providers (no plaintext keys exposed)
   */
  public getAllCredentialsStatus(): Record<string, { configured: boolean; maskedKey?: string }> {
    const baseProviders = [
      'cline', 'anthropic', 'anthropic-oauth', 'openai', 'openai-oauth', 'antigravity', 'ollama', 'openrouter', 'opencode', 'custom',
    ];
    let storedProviders: string[] = [];
    try {
      const stmt = this.db.prepare('SELECT provider FROM credentials');
      const rows = stmt.all() as Array<{ provider: string }>;
      storedProviders = rows
        .map((r) => r.provider)
        .filter((provider) => Boolean(provider) && provider !== 'memory-embedding');
    } catch {}

    const allProviders = Array.from(new Set([...baseProviders, ...storedProviders]));
    const result: Record<string, { configured: boolean; maskedKey?: string }> = {};

    for (const provider of allProviders) {
      if (provider === 'ollama' || provider === 'lmstudio' || provider === 'vllm') {
        result[provider] = { configured: true, maskedKey: 'Local daemon (免金鑰)' };
        continue;
      }

      // For the plain `anthropic` slot, only report a *direct* key/env value — the
      // Claude subscription OAuth session is surfaced separately under `anthropic-oauth`.
      const key = this.getApiKey(provider, { oauthFallback: false });
      if (key && key.trim()) {
        if (provider === 'antigravity' || provider === 'anthropic-oauth' || provider === 'openai-oauth') {
          const providerLabel =
            provider === 'antigravity' ? '已登入 Google 帳號' :
              provider === 'openai-oauth' ? '已登入 OpenAI 帳號' : '已登入 Claude 帳號';
          let emailLabel = providerLabel;
          try {
            const parsed = JSON.parse(key);
            if (parsed.email) {
              emailLabel = `已連結 (${parsed.email})`;
            }
          } catch {}
          result[provider] = {
            configured: true,
            maskedKey: emailLabel,
          };
        } else {
          result[provider] = {
            configured: true,
            maskedKey: this.security.maskApiKey(key),
          };
        }
      } else {
        result[provider] = {
          configured: false,
        };
      }
    }

    return result;
  }

  /**
   * Deletes the stored encrypted API Key for a provider
   */
  public deleteApiKey(provider: string): void {
    const stmt = this.db.prepare('DELETE FROM credentials WHERE provider = ?');
    stmt.run(provider);
  }

  // --- Initial State and Bulk Import ---

  public getInitialState(): {
    folders: WorkspaceFolder[];
    sessions: ChatSession[];
    activeSessionId: string | null;
    activeFolderId: string | null;
    settings: Record<string, string>;
    credentials: Record<string, { configured: boolean; maskedKey?: string }>;
  } {
    const folders = this.getFolders();
    const sessions = this.getSessions({ includeMessages: true });
    const settings = this.getSettings();
    const credentials = this.getAllCredentialsStatus();

    let activeSessionId = settings['active_session_id'] || null;
    let activeFolderId = settings['active_folder_id'] || null;

    if (!activeSessionId && sessions.length > 0) {
      activeSessionId = sessions[0]!.id;
    }
    if (!activeFolderId && folders.length > 0) {
      activeFolderId = folders[0]!.id;
    }

    return {
      folders,
      sessions,
      activeSessionId,
      activeFolderId,
      settings,
      credentials,
    };
  }

  public importLegacyData(data: {
    folders?: WorkspaceFolder[];
    sessions?: ChatSession[];
    settings?: Record<string, string>;
  }): {
    importedFolders: number;
    importedSessions: number;
    importedMessages: number;
  } {
    return this.runInTransaction(() => {
      let importedFolders = 0;
      let importedSessions = 0;
      let importedMessages = 0;

      if (Array.isArray(data.folders) && data.folders.length > 0) {
        this.saveFolders(data.folders);
        importedFolders = data.folders.length;
      }

      if (Array.isArray(data.sessions) && data.sessions.length > 0) {
        for (const s of data.sessions) {
          this.saveSession(s, true);
          importedSessions++;
          if (Array.isArray(s.messages)) {
            importedMessages += s.messages.length;
          }
        }
      }

      if (data.settings && typeof data.settings === 'object') {
        this.saveSettings(data.settings);
      }

      return {
        importedFolders,
        importedSessions,
        importedMessages,
      };
    });
  }

  // --- Swarm Persistence Adapter ---

  private parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  public saveSwarmBoard(state: SwarmBoardState): void {
    this.runInTransaction(() => {
      const now = Date.now();
      const updatedAt = state.updatedAt || now;

      const boardStmt = this.db.prepare(`
        INSERT INTO swarm_boards (
          session_id, title, head_seq, plan_json, stall_monitor_enabled, last_activity_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          title = excluded.title,
          head_seq = excluded.head_seq,
          plan_json = excluded.plan_json,
          stall_monitor_enabled = excluded.stall_monitor_enabled,
          last_activity_at = excluded.last_activity_at,
          updated_at = excluded.updated_at;
      `);
      boardStmt.run(
        state.sessionId,
        state.title ?? '',
        state.headSeq ?? 0,
        state.plan ? JSON.stringify(state.plan) : null,
        state.stallMonitorEnabled === undefined ? null : state.stallMonitorEnabled ? 1 : 0,
        state.lastActivityAt ?? null,
        updatedAt,
      );

      this.db.prepare('DELETE FROM swarm_members WHERE session_id = ?').run(state.sessionId);
      if (state.members.length > 0) {
        const memberStmt = this.db.prepare(`
          INSERT INTO swarm_members (
            session_id, name, subagent_id, role, type_name, model, status, added_by,
            workspace_isolation, forked_from, channels_json, waiting_since_seq,
            wait_mentions_only, wait_reason, worktree_path, worktree_branch,
            created_at, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const m of state.members) {
          memberStmt.run(
            state.sessionId,
            m.name,
            m.subagentId,
            m.role,
            m.typeName,
            m.model ?? null,
            m.status,
            m.addedBy,
            m.workspaceIsolation ?? null,
            m.forkedFrom ?? null,
            m.channels ? JSON.stringify(m.channels) : null,
            m.waitingSinceSeq ?? null,
            m.waitMentionsOnly === undefined ? null : m.waitMentionsOnly ? 1 : 0,
            m.waitReason ?? null,
            m.worktreePath ?? null,
            m.worktreeBranch ?? null,
            m.createdAt || now,
            m.updatedAt || now,
          );
        }
      }

      this.db.prepare('DELETE FROM swarm_channels WHERE session_id = ?').run(state.sessionId);
      if (state.channels.length > 0) {
        const channelStmt = this.db.prepare(`
          INSERT INTO swarm_channels (
            session_id, name, topic, created_by, created_at, archived, members_json
          )
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        for (const ch of state.channels) {
          channelStmt.run(
            state.sessionId,
            ch.name,
            ch.topic ?? null,
            ch.createdBy,
            ch.createdAt || now,
            ch.archived ? 1 : 0,
            JSON.stringify(ch.members ?? []),
          );
        }
      }

      if (state.messages.length > 0) {
        const msgStmt = this.db.prepare(`
          INSERT INTO swarm_messages (
            id, session_id, seq, channel, sender, sender_subagent_id, content,
            mentions_json, kind, screenshots_json, timestamp
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            seq = excluded.seq,
            channel = excluded.channel,
            sender = excluded.sender,
            sender_subagent_id = excluded.sender_subagent_id,
            content = excluded.content,
            mentions_json = excluded.mentions_json,
            kind = excluded.kind,
            screenshots_json = excluded.screenshots_json,
            timestamp = excluded.timestamp;
        `);
        for (const msg of state.messages) {
          msgStmt.run(
            msg.id,
            msg.sessionId || state.sessionId,
            msg.seq,
            msg.channel || 'main',
            msg.sender,
            msg.senderSubagentId ?? null,
            msg.content,
            JSON.stringify(msg.mentions ?? []),
            msg.kind ?? null,
            msg.screenshots ? JSON.stringify(msg.screenshots) : null,
            msg.timestamp || now,
          );
        }
      }
    });
  }

  public loadSwarmBoard(sessionId: string): SwarmBoardState | null {
    const boardRow = this.db
      .prepare(
        `SELECT session_id, title, head_seq, plan_json, stall_monitor_enabled, last_activity_at, updated_at
         FROM swarm_boards WHERE session_id = ?`,
      )
      .get(sessionId) as
      | {
          session_id: string;
          title: string;
          head_seq: number;
          plan_json: string | null;
          stall_monitor_enabled: number | null;
          last_activity_at: number | null;
          updated_at: number;
        }
      | undefined;

    if (!boardRow) {
      return null;
    }

    const memberRows = this.db
      .prepare(
        `SELECT name, subagent_id, role, type_name, model, status, added_by,
                workspace_isolation, forked_from, channels_json, waiting_since_seq,
                wait_mentions_only, wait_reason, worktree_path, worktree_branch,
                created_at, updated_at
         FROM swarm_members WHERE session_id = ? ORDER BY created_at ASC`,
      )
      .all(sessionId) as Array<{
      name: string;
      subagent_id: string;
      role: string;
      type_name: string;
      model: string | null;
      status: string;
      added_by: string;
      workspace_isolation: string | null;
      forked_from: string | null;
      channels_json: string | null;
      waiting_since_seq: number | null;
      wait_mentions_only: number | null;
      wait_reason: string | null;
      worktree_path: string | null;
      worktree_branch: string | null;
      created_at: number;
      updated_at: number;
    }>;

    const channelRows = this.db
      .prepare(
        `SELECT name, topic, created_by, created_at, archived, members_json
         FROM swarm_channels WHERE session_id = ? ORDER BY created_at ASC`,
      )
      .all(sessionId) as Array<{
      name: string;
      topic: string | null;
      created_by: string;
      created_at: number;
      archived: number | null;
      members_json: string;
    }>;

    const messageRows = this.db
      .prepare(
        `SELECT id, session_id, seq, channel, sender, sender_subagent_id, content,
                mentions_json, kind, screenshots_json, timestamp
         FROM swarm_messages WHERE session_id = ? ORDER BY seq ASC, timestamp ASC`,
      )
      .all(sessionId) as Array<{
      id: string;
      session_id: string;
      seq: number;
      channel: string;
      sender: string;
      sender_subagent_id: string | null;
      content: string;
      mentions_json: string;
      kind: string | null;
      screenshots_json: string | null;
      timestamp: number;
    }>;

    const members: SwarmMemberInfo[] = memberRows.map((r) => ({
      name: r.name,
      subagentId: r.subagent_id,
      role: r.role,
      typeName: r.type_name,
      ...(r.model !== null ? { model: r.model } : {}),
      status: r.status as SubagentStatus,
      addedBy: r.added_by,
      ...(r.workspace_isolation !== null
        ? { workspaceIsolation: r.workspace_isolation as SwarmWorkspaceMode }
        : {}),
      ...(r.forked_from !== null ? { forkedFrom: r.forked_from } : {}),
      ...(r.channels_json !== null
        ? { channels: this.parseJsonSafe<string[]>(r.channels_json, ['main']) }
        : {}),
      ...(r.waiting_since_seq !== null ? { waitingSinceSeq: r.waiting_since_seq } : {}),
      ...(r.wait_mentions_only !== null
        ? { waitMentionsOnly: Boolean(r.wait_mentions_only) }
        : {}),
      ...(r.wait_reason !== null ? { waitReason: r.wait_reason } : {}),
      ...(r.worktree_path !== null ? { worktreePath: r.worktree_path } : {}),
      ...(r.worktree_branch !== null ? { worktreeBranch: r.worktree_branch } : {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));

    const channels: SwarmChannelInfo[] = channelRows.map((r) => ({
      name: r.name,
      ...(r.topic !== null ? { topic: r.topic } : {}),
      createdBy: r.created_by,
      createdAt: r.created_at,
      archived: Boolean(r.archived),
      members: this.parseJsonSafe<string[]>(r.members_json, []),
    }));

    const messages: SwarmMessage[] = messageRows.map((r) => {
      const screenshots = this.parseJsonSafe<SwarmScreenshot[] | undefined>(
        r.screenshots_json,
        undefined,
      );
      return {
        id: r.id,
        seq: r.seq,
        sessionId: r.session_id,
        channel: r.channel,
        sender: r.sender,
        ...(r.sender_subagent_id !== null ? { senderSubagentId: r.sender_subagent_id } : {}),
        content: r.content,
        ...(r.kind !== null ? { kind: r.kind as SwarmMessageKind } : {}),
        mentions: this.parseJsonSafe<string[]>(r.mentions_json, []),
        ...(screenshots && screenshots.length > 0 ? { screenshots } : {}),
        timestamp: r.timestamp,
      };
    });

    const plan = this.parseJsonSafe<SwarmPlanOverview | undefined>(boardRow.plan_json, undefined);

    return {
      sessionId: boardRow.session_id,
      title: boardRow.title,
      headSeq: boardRow.head_seq,
      channels,
      members,
      messages,
      ...(plan ? { plan } : {}),
      ...(boardRow.stall_monitor_enabled !== null
        ? { stallMonitorEnabled: Boolean(boardRow.stall_monitor_enabled) }
        : {}),
      ...(boardRow.last_activity_at !== null
        ? { lastActivityAt: boardRow.last_activity_at }
        : {}),
      updatedAt: boardRow.updated_at,
    };
  }

  public appendSwarmMessage(message: SwarmMessage): void {
    this.runInTransaction(() => {
      const ts = message.timestamp || Date.now();
      this.db
        .prepare(
          `INSERT OR IGNORE INTO swarm_messages (
            id, session_id, seq, channel, sender, sender_subagent_id, content,
            mentions_json, kind, screenshots_json, timestamp
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          message.id,
          message.sessionId,
          message.seq,
          message.channel || 'main',
          message.sender,
          message.senderSubagentId ?? null,
          message.content,
          JSON.stringify(message.mentions ?? []),
          message.kind ?? null,
          message.screenshots ? JSON.stringify(message.screenshots) : null,
          ts,
        );

      this.db
        .prepare(
          `INSERT INTO swarm_boards (
            session_id, title, head_seq, plan_json, stall_monitor_enabled, last_activity_at, updated_at
          )
          VALUES (?, '', ?, NULL, NULL, ?, ?)
          ON CONFLICT(session_id) DO UPDATE SET
            head_seq = CASE
              WHEN excluded.head_seq > swarm_boards.head_seq THEN excluded.head_seq
              ELSE swarm_boards.head_seq
            END,
            last_activity_at = excluded.last_activity_at,
            updated_at = excluded.updated_at`,
        )
        .run(message.sessionId, message.seq, ts, ts);
    });
  }

  public deleteSwarmBoard(sessionId: string): void {
    this.runInTransaction(() => {
      this.db.prepare('DELETE FROM swarm_messages WHERE session_id = ?').run(sessionId);
      this.db.prepare('DELETE FROM swarm_channels WHERE session_id = ?').run(sessionId);
      this.db.prepare('DELETE FROM swarm_members WHERE session_id = ?').run(sessionId);
      this.db.prepare('DELETE FROM swarm_boards WHERE session_id = ?').run(sessionId);
    });
  }

  // --- Decision Stats Persistence Adapter ---

  public recordDecisionCall(
    event: DecisionCallEventInput,
    maxRecentEvents = DEFAULT_DECISION_RECENT_EVENTS_LIMIT,
  ): void {
    const retention = Math.max(
      1,
      Math.min(MAX_DECISION_RECENT_EVENTS_LIMIT, Math.floor(maxRecentEvents)),
    );
    const timestamp =
      typeof event.timestamp === 'number' && Number.isFinite(event.timestamp)
        ? Math.round(event.timestamp)
        : Date.now();
    const latencyMs =
      typeof event.latencyMs === 'number' && Number.isFinite(event.latencyMs)
        ? Math.max(0, Math.round(event.latencyMs))
        : 0;
    const model = event.model?.trim() || 'unknown';
    const isSuccess = event.outcome === 'success';
    const isFallback = event.outcome === 'fallback';
    const isFailure = event.outcome === 'failure';
    const confidence =
      typeof event.confidence === 'number' && Number.isFinite(event.confidence)
        ? Math.max(0, Math.min(1, event.confidence))
        : null;
    const errorType = event.errorType ?? null;
    const errorMessage = event.errorMessage ?? null;
    const detail = event.detail ?? null;

    this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO decision_stats (
            feature, provider, model,
            success_count, fallback_count, failure_count, total_latency_ms,
            last_success_at, last_fallback_at, last_failure_at,
            last_error_type, last_error_message, last_event_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(feature, provider, model) DO UPDATE SET
            success_count = decision_stats.success_count + excluded.success_count,
            fallback_count = decision_stats.fallback_count + excluded.fallback_count,
            failure_count = decision_stats.failure_count + excluded.failure_count,
            total_latency_ms = decision_stats.total_latency_ms + excluded.total_latency_ms,
            last_success_at = CASE
              WHEN excluded.last_success_at IS NOT NULL AND (
                decision_stats.last_success_at IS NULL OR excluded.last_success_at > decision_stats.last_success_at
              ) THEN excluded.last_success_at
              ELSE decision_stats.last_success_at
            END,
            last_fallback_at = CASE
              WHEN excluded.last_fallback_at IS NOT NULL AND (
                decision_stats.last_fallback_at IS NULL OR excluded.last_fallback_at > decision_stats.last_fallback_at
              ) THEN excluded.last_fallback_at
              ELSE decision_stats.last_fallback_at
            END,
            last_failure_at = CASE
              WHEN excluded.last_failure_at IS NOT NULL AND (
                decision_stats.last_failure_at IS NULL OR excluded.last_failure_at >= decision_stats.last_failure_at
              ) THEN excluded.last_failure_at
              ELSE decision_stats.last_failure_at
            END,
            last_error_type = CASE
              WHEN excluded.last_failure_at IS NOT NULL AND (
                decision_stats.last_failure_at IS NULL OR excluded.last_failure_at >= decision_stats.last_failure_at
              ) THEN excluded.last_error_type
              ELSE decision_stats.last_error_type
            END,
            last_error_message = CASE
              WHEN excluded.last_failure_at IS NOT NULL AND (
                decision_stats.last_failure_at IS NULL OR excluded.last_failure_at >= decision_stats.last_failure_at
              ) THEN excluded.last_error_message
              ELSE decision_stats.last_error_message
            END,
            last_event_at = MAX(decision_stats.last_event_at, excluded.last_event_at)`,
        )
        .run(
          event.feature,
          event.provider,
          model,
          isSuccess ? 1 : 0,
          isFallback ? 1 : 0,
          isFailure ? 1 : 0,
          latencyMs,
          isSuccess ? timestamp : null,
          isFallback ? timestamp : null,
          isFailure ? timestamp : null,
          isFailure ? errorType : null,
          isFailure ? errorMessage : null,
          timestamp,
        );

      this.db
        .prepare(
          `INSERT INTO decision_events (
            feature, provider, model, outcome, latency_ms,
            confidence, error_type, error_message, detail, timestamp
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          event.feature,
          event.provider,
          model,
          event.outcome,
          latencyMs,
          confidence,
          errorType,
          errorMessage,
          detail,
          timestamp,
        );

      this.db
        .prepare(
          `DELETE FROM decision_events
           WHERE id NOT IN (
             SELECT id FROM decision_events ORDER BY timestamp DESC, id DESC LIMIT ?
           )`,
        )
        .run(retention);
    });
  }

  public getDecisionStats(options?: { recentLimit?: number }): DecisionStatsSnapshot {
    const rawLimit = options?.recentLimit;
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(MAX_DECISION_RECENT_EVENTS_LIMIT, Math.floor(rawLimit)))
        : DEFAULT_DECISION_RECENT_EVENTS_LIMIT;

    const bucketRows = this.db
      .prepare(
        `SELECT feature, provider, model,
                success_count, fallback_count, failure_count, total_latency_ms,
                last_success_at, last_fallback_at, last_failure_at,
                last_error_type, last_error_message, last_event_at
         FROM decision_stats`,
      )
      .all() as Array<{
      feature: string;
      provider: string;
      model: string;
      success_count: number;
      fallback_count: number;
      failure_count: number;
      total_latency_ms: number;
      last_success_at: number | null;
      last_fallback_at: number | null;
      last_failure_at: number | null;
      last_error_type: string | null;
      last_error_message: string | null;
      last_event_at: number;
    }>;

    const buckets: DecisionModelStatsBucket[] = [];
    for (const r of bucketRows) {
      if (!isDecisionStatFeature(r.feature) || !isDecisionProviderType(r.provider)) {
        continue;
      }
      const totalCalls = r.success_count + r.fallback_count + r.failure_count;
      buckets.push({
        feature: r.feature,
        provider: r.provider,
        model: r.model,
        totalCalls,
        successCount: r.success_count,
        fallbackCount: r.fallback_count,
        failureCount: r.failure_count,
        successRate: totalCalls > 0 ? Number((r.success_count / totalCalls).toFixed(4)) : 0,
        totalLatencyMs: r.total_latency_ms,
        avgLatencyMs: totalCalls > 0 ? Math.round(r.total_latency_ms / totalCalls) : 0,
        ...(r.last_success_at !== null ? { lastSuccessAt: r.last_success_at } : {}),
        ...(r.last_fallback_at !== null ? { lastFallbackAt: r.last_fallback_at } : {}),
        ...(r.last_failure_at !== null ? { lastFailureAt: r.last_failure_at } : {}),
        ...(r.last_error_type !== null && isDecisionErrorType(r.last_error_type)
          ? { lastErrorType: r.last_error_type }
          : {}),
        ...(r.last_error_message !== null ? { lastErrorMessage: r.last_error_message } : {}),
        lastEventAt: r.last_event_at,
      });
    }

    const eventRows = this.db
      .prepare(
        `SELECT id, feature, provider, model, outcome, latency_ms,
                confidence, error_type, error_message, detail, timestamp
         FROM decision_events
         ORDER BY timestamp DESC, id DESC
         LIMIT ?`,
      )
      .all(limit) as Array<{
      id: number;
      feature: string;
      provider: string;
      model: string;
      outcome: string;
      latency_ms: number;
      confidence: number | null;
      error_type: string | null;
      error_message: string | null;
      detail: string | null;
      timestamp: number;
    }>;

    const recentEvents: DecisionCallEvent[] = [];
    for (const r of eventRows) {
      if (
        !isDecisionStatFeature(r.feature) ||
        !isDecisionProviderType(r.provider) ||
        !isDecisionCallOutcome(r.outcome)
      ) {
        continue;
      }
      recentEvents.push({
        id: r.id,
        feature: r.feature,
        provider: r.provider,
        model: r.model,
        outcome: r.outcome,
        latencyMs: r.latency_ms,
        ...(r.confidence !== null ? { confidence: r.confidence } : {}),
        ...(r.error_type !== null && isDecisionErrorType(r.error_type)
          ? { errorType: r.error_type }
          : {}),
        ...(r.error_message !== null ? { errorMessage: r.error_message } : {}),
        ...(r.detail !== null ? { detail: r.detail } : {}),
        timestamp: r.timestamp,
      });
    }

    return buildDecisionStatsSnapshot(buckets, recentEvents, limit);
  }

  public resetDecisionStats(): void {
    this.runInTransaction(() => {
      this.db.exec('DELETE FROM decision_stats;');
      this.db.exec('DELETE FROM decision_events;');
    });
  }

  public close(): void {
    this.db.close();
  }
}

