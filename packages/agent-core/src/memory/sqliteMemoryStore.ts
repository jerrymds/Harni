import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type {
  CreateMemoryInput,
  MemoryCategory,
  MemoryItem,
  MemoryListResponse,
  MemoryScope,
  MemorySearchOptions,
  MemorySource,
  MemoryStats,
  UpdateMemoryInput,
} from '@harni/types';
import {
  buildFtsMatchQuery,
  computeWorkspaceKey,
  normalizeWorkspaceRoot,
  sanitizeMemoryField,
  tokenizeForFts,
} from './memoryTokenizer.js';

export interface SqliteMemoryStoreOptions {
  db?: DatabaseSync;
  dbPath?: string;
  maxPerPartition?: number;
}

const VALID_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

function clampConfidence(value: number | undefined, fallback = 0.85): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(1, Math.max(0, value));
}

function sanitizeTags(tags: string[] | undefined): string[] {
  if (!Array.isArray(tags)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const cleaned = sanitizeMemoryField(String(raw), 60, true);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= 20) break;
  }
  return result;
}

function sanitizeRelatedFiles(files: string[] | undefined): string[] {
  if (!Array.isArray(files)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of files) {
    const cleaned = sanitizeMemoryField(String(raw), 260, true);
    if (!cleaned) continue;
    const key = cleaned.replace(/\\/g, '/').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= 50) break;
  }
  return result;
}

function parseJsonStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string');
    }
  } catch {
    // ignore malformed JSON
  }
  return [];
}

function asString(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function asOptionalString(val: unknown): string | undefined {
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

function asNumber(val: unknown, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function asOptionalNumber(val: unknown): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function mapRowToMemoryItem(row: Record<string, unknown>): MemoryItem {
  const scope = (row.scope === 'global' ? 'global' : 'workspace') as MemoryScope;
  const category = asString(row.category, 'fact') as MemoryCategory;
  const source = asString(row.source, 'explicit_tool') as MemorySource;
  const stale = Number(row.stale) === 1;
  const staleReason = asOptionalString(row.stale_reason);
  const staleCheckedAt = asOptionalNumber(row.stale_checked_at);
  const gitCommit = asOptionalString(row.git_commit);
  const promotedTo = asOptionalString(row.promoted_to);

  return {
    id: asString(row.id),
    scope,
    workspaceRoot: asOptionalString(row.workspace_root),
    workspaceKey: asOptionalString(row.workspace_key),
    category,
    title: asString(row.title),
    content: asString(row.content),
    triggerCondition: asOptionalString(row.trigger_condition),
    tags: parseJsonStringArray(row.tags),
    relatedFiles: parseJsonStringArray(row.related_files),
    pinned: Number(row.pinned) === 1,
    confidence: asNumber(row.confidence, 0.85),
    source,
    sourceSessionId: asOptionalString(row.source_session_id),
    accessCount: asNumber(row.access_count, 0),
    lastAccessedAt: asOptionalNumber(row.last_accessed_at),
    createdAt: asNumber(row.created_at, 0),
    updatedAt: asNumber(row.updated_at, 0),
    stale,
    ...(staleReason !== undefined ? { staleReason } : {}),
    ...(staleCheckedAt !== undefined ? { staleCheckedAt } : {}),
    ...(gitCommit !== undefined ? { gitCommit } : {}),
    ...(promotedTo !== undefined ? { promotedTo } : {}),
  };
}

function doesRelatedFileMatch(item: MemoryItem, targetFile: string): boolean {
  const normTarget = targetFile.trim().replace(/\\/g, '/').toLowerCase();
  if (!normTarget) return true;
  return item.relatedFiles.some((f) => {
    const fNorm = f.replace(/\\/g, '/').toLowerCase();
    if (!fNorm) return false;
    return fNorm.includes(normTarget) || normTarget.includes(fNorm);
  });
}

function doesTagsMatch(item: MemoryItem, targetTags: string[]): boolean {
  const normalizedTargets = targetTags.map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (normalizedTargets.length === 0) return true;
  const itemTags = new Set(item.tags.map((t) => t.toLowerCase()));
  return normalizedTargets.some((t) => itemTags.has(t));
}

export class SqliteMemoryStore {
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly maxPerPartition: number;

  constructor(options: SqliteMemoryStoreOptions = {}) {
    this.maxPerPartition = options.maxPerPartition ?? 500;

    if (options.db) {
      this.db = options.db;
      this.ownsDb = false;
    } else {
      const targetPath = options.dbPath ?? ':memory:';
      if (targetPath !== ':memory:') {
        fs.mkdirSync(path.dirname(path.resolve(targetPath)), { recursive: true });
      }
      this.db = new DatabaseSync(targetPath);
      this.ownsDb = true;
      if (targetPath !== ':memory:') {
        this.db.exec('PRAGMA journal_mode = WAL;');
      }
    }

    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');

    this.initSchema();
  }

  public initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL CHECK (scope IN ('global', 'workspace')),
        workspace_root TEXT,
        workspace_key TEXT,
        category TEXT NOT NULL CHECK (category IN ('preference', 'fact', 'procedural', 'pitfall', 'decision')),
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        trigger_condition TEXT,
        tags TEXT NOT NULL DEFAULT '[]',
        related_files TEXT NOT NULL DEFAULT '[]',
        pinned INTEGER NOT NULL DEFAULT 0,
        confidence REAL NOT NULL DEFAULT 0.85,
        source TEXT NOT NULL CHECK (source IN ('explicit_tool', 'user_ui', 'auto_experience', 'migrated', 'reflection', 'user_feedback', 'compaction_flush')),
        source_session_id TEXT,
        access_count INTEGER NOT NULL DEFAULT 0,
        last_accessed_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        stale INTEGER NOT NULL DEFAULT 0,
        stale_reason TEXT,
        stale_checked_at INTEGER,
        git_commit TEXT,
        promoted_to TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_memories_scope_ws ON memories(scope, workspace_key);
      CREATE INDEX IF NOT EXISTS idx_memories_category ON memories(category);
      CREATE INDEX IF NOT EXISTS idx_memories_updated_at ON memories(updated_at DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
        memory_id UNINDEXED,
        title_tokens,
        content_tokens,
        tags_tokens,
        files_tokens,
        tokenize = 'unicode61'
      );

      CREATE TABLE IF NOT EXISTS memory_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    const tableMeta = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'memories'")
      .get() as Record<string, unknown> | undefined;
    const existingSql = typeof tableMeta?.sql === 'string' ? tableMeta.sql : '';

    if (existingSql && !existingSql.includes("'reflection'")) {
      this.runInTransaction(() => {
        this.db.exec(`
          DROP TABLE IF EXISTS memories_v2;
          CREATE TABLE memories_v2 (
            id TEXT PRIMARY KEY,
            scope TEXT NOT NULL CHECK (scope IN ('global', 'workspace')),
            workspace_root TEXT,
            workspace_key TEXT,
            category TEXT NOT NULL CHECK (category IN ('preference', 'fact', 'procedural', 'pitfall', 'decision')),
            title TEXT NOT NULL,
            content TEXT NOT NULL,
            trigger_condition TEXT,
            tags TEXT NOT NULL DEFAULT '[]',
            related_files TEXT NOT NULL DEFAULT '[]',
            pinned INTEGER NOT NULL DEFAULT 0,
            confidence REAL NOT NULL DEFAULT 0.85,
            source TEXT NOT NULL CHECK (source IN ('explicit_tool', 'user_ui', 'auto_experience', 'migrated', 'reflection', 'user_feedback', 'compaction_flush')),
            source_session_id TEXT,
            access_count INTEGER NOT NULL DEFAULT 0,
            last_accessed_at INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            stale INTEGER NOT NULL DEFAULT 0,
            stale_reason TEXT,
            stale_checked_at INTEGER,
            git_commit TEXT,
            promoted_to TEXT
          );
          INSERT INTO memories_v2 (
            id, scope, workspace_root, workspace_key, category, title, content,
            trigger_condition, tags, related_files, pinned, confidence, source,
            source_session_id, access_count, last_accessed_at, created_at, updated_at
          )
          SELECT
            id, scope, workspace_root, workspace_key, category, title, content,
            trigger_condition, tags, related_files, pinned, confidence, source,
            source_session_id, access_count, last_accessed_at, created_at, updated_at
          FROM memories;
          DROP TABLE memories;
          ALTER TABLE memories_v2 RENAME TO memories;
          CREATE INDEX IF NOT EXISTS idx_memories_scope_ws ON memories(scope, workspace_key);
          CREATE INDEX IF NOT EXISTS idx_memories_category ON memories(category);
          CREATE INDEX IF NOT EXISTS idx_memories_updated_at ON memories(updated_at DESC);
        `);
      });
    }

    const colRows = this.db
      .prepare('PRAGMA table_info(memories)')
      .all() as Array<Record<string, unknown>>;
    const existingCols = new Set(colRows.map((r) => asString(r.name)));
    const phase3Columns: Array<{ name: string; ddl: string }> = [
      { name: 'stale', ddl: 'ALTER TABLE memories ADD COLUMN stale INTEGER NOT NULL DEFAULT 0' },
      { name: 'stale_reason', ddl: 'ALTER TABLE memories ADD COLUMN stale_reason TEXT' },
      { name: 'stale_checked_at', ddl: 'ALTER TABLE memories ADD COLUMN stale_checked_at INTEGER' },
      { name: 'git_commit', ddl: 'ALTER TABLE memories ADD COLUMN git_commit TEXT' },
      { name: 'promoted_to', ddl: 'ALTER TABLE memories ADD COLUMN promoted_to TEXT' },
    ];
    for (const col of phase3Columns) {
      if (!existingCols.has(col.name)) {
        this.db.exec(col.ddl);
      }
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memory_embeddings (
        memory_id TEXT PRIMARY KEY,
        model TEXT NOT NULL,
        dimensions INTEGER NOT NULL,
        vector BLOB NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY(memory_id) REFERENCES memories(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_memory_embeddings_model_dim ON memory_embeddings(model, dimensions);
    `);
  }

  public getDatabase(): DatabaseSync {
    return this.db;
  }

  private runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failures
      }
      throw err;
    }
  }

  private syncFtsRow(item: MemoryItem): void {
    this.db.prepare('DELETE FROM memories_fts WHERE memory_id = ?').run(item.id);
    this.db
      .prepare(
        `INSERT INTO memories_fts (memory_id, title_tokens, content_tokens, tags_tokens, files_tokens)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        item.id,
        tokenizeForFts(item.title),
        tokenizeForFts([item.content, item.triggerCondition ?? ''].filter(Boolean).join(' ')),
        tokenizeForFts(item.tags.join(' ')),
        tokenizeForFts(item.relatedFiles.join(' ')),
      );
  }

  private prunePartition(scope: MemoryScope, workspaceKey: string | null): void {
    if (this.maxPerPartition <= 0) return;

    const countRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM memories
         WHERE scope = ? AND workspace_key IS ?`,
      )
      .get(scope, workspaceKey) as Record<string, unknown> | undefined;

    const totalCount = asNumber(countRow?.cnt, 0);
    const excess = totalCount - this.maxPerPartition;
    if (excess <= 0) return;

    const rowsToDelete = this.db
      .prepare(
        `SELECT id FROM memories
         WHERE scope = ? AND workspace_key IS ? AND pinned = 0
         ORDER BY COALESCE(last_accessed_at, updated_at) ASC, updated_at ASC
         LIMIT ?`,
      )
      .all(scope, workspaceKey, excess) as Array<Record<string, unknown>>;

    const delMem = this.db.prepare('DELETE FROM memories WHERE id = ?');
    const delFts = this.db.prepare('DELETE FROM memories_fts WHERE memory_id = ?');
    const delEmb = this.db.prepare('DELETE FROM memory_embeddings WHERE memory_id = ?');

    for (const row of rowsToDelete) {
      const targetId = asString(row.id);
      if (!targetId) continue;
      delFts.run(targetId);
      delEmb.run(targetId);
      delMem.run(targetId);
    }
  }

  public create(input: CreateMemoryInput): MemoryItem {
    const id = input.id !== undefined ? input.id.trim() : crypto.randomUUID();
    if (!VALID_ID_REGEX.test(id)) {
      throw new Error(`Invalid memory ID: "${id}". ID must match /^[A-Za-z0-9_-]{1,64}$/.`);
    }

    const scope: MemoryScope =
      input.scope ?? (input.workspaceRoot && input.workspaceRoot.trim() ? 'workspace' : 'global');

    let workspaceRoot: string | undefined;
    let workspaceKey: string | undefined;
    if (scope === 'workspace') {
      if (!input.workspaceRoot || !input.workspaceRoot.trim()) {
        throw new Error('workspaceRoot is required when creating a workspace-scoped memory.');
      }
      workspaceRoot = normalizeWorkspaceRoot(input.workspaceRoot);
      workspaceKey = computeWorkspaceKey(workspaceRoot);
    }

    const title = sanitizeMemoryField(input.title, 120, true);
    if (!title) {
      throw new Error('Memory title cannot be empty.');
    }

    const content = sanitizeMemoryField(input.content, 2000, false);
    if (!content.trim()) {
      throw new Error('Memory content cannot be empty.');
    }

    const triggerCondition =
      input.triggerCondition !== undefined
        ? sanitizeMemoryField(input.triggerCondition, 300, false).trim() || undefined
        : undefined;

    const tags = sanitizeTags(input.tags);
    const relatedFiles = sanitizeRelatedFiles(input.relatedFiles);
    const category: MemoryCategory = input.category ?? 'fact';
    const pinned = Boolean(input.pinned);
    const confidence = clampConfidence(input.confidence, 0.85);
    const source: MemorySource = input.source ?? 'explicit_tool';
    const sourceSessionId = input.sourceSessionId?.trim() || undefined;
    const gitCommit = input.gitCommit?.trim() || undefined;
    const now = Date.now();

    const item: MemoryItem = {
      id,
      scope,
      ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
      ...(workspaceKey !== undefined ? { workspaceKey } : {}),
      category,
      title,
      content,
      ...(triggerCondition !== undefined ? { triggerCondition } : {}),
      tags,
      relatedFiles,
      pinned,
      confidence,
      source,
      ...(sourceSessionId !== undefined ? { sourceSessionId } : {}),
      accessCount: 0,
      createdAt: now,
      updatedAt: now,
      stale: false,
      ...(gitCommit !== undefined ? { gitCommit } : {}),
    };

    this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO memories (
             id, scope, workspace_root, workspace_key, category, title, content,
             trigger_condition, tags, related_files, pinned, confidence, source,
             source_session_id, access_count, last_accessed_at, created_at, updated_at,
             stale, stale_reason, stale_checked_at, git_commit, promoted_to
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          item.id,
          item.scope,
          item.workspaceRoot ?? null,
          item.workspaceKey ?? null,
          item.category,
          item.title,
          item.content,
          item.triggerCondition ?? null,
          JSON.stringify(item.tags),
          JSON.stringify(item.relatedFiles),
          item.pinned ? 1 : 0,
          item.confidence,
          item.source,
          item.sourceSessionId ?? null,
          item.accessCount,
          null,
          item.createdAt,
          item.updatedAt,
          0,
          null,
          null,
          item.gitCommit ?? null,
          null,
        );

      this.syncFtsRow(item);
      this.prunePartition(item.scope, item.workspaceKey ?? null);
    });

    return item;
  }

  public getById(id: string): MemoryItem | null {
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapRowToMemoryItem(row) : null;
  }

  public getByIds(ids: string[]): MemoryItem[] {
    const uniqueIds = Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));
    if (uniqueIds.length === 0) return [];

    const placeholders = uniqueIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT * FROM memories WHERE id IN (${placeholders})`)
      .all(...uniqueIds) as Array<Record<string, unknown>>;

    return rows.map((row) => mapRowToMemoryItem(row));
  }

  public findByExactTitle(
    scope: MemoryScope,
    workspaceKey: string | null,
    title: string,
  ): MemoryItem | null {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) return null;

    const row = this.db
      .prepare(
        `SELECT * FROM memories
         WHERE scope = ?
           AND workspace_key IS ?
           AND LOWER(TRIM(title)) = LOWER(TRIM(?))
         ORDER BY updated_at DESC
         LIMIT 1`,
      )
      .get(scope, workspaceKey, trimmedTitle) as Record<string, unknown> | undefined;

    return row ? mapRowToMemoryItem(row) : null;
  }

  public update(id: string, patch: UpdateMemoryInput): MemoryItem | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const nextScope: MemoryScope = patch.scope ?? existing.scope;
    let nextWorkspaceRoot: string | undefined;
    let nextWorkspaceKey: string | undefined;

    if (nextScope === 'workspace') {
      const rawWs = patch.workspaceRoot ?? existing.workspaceRoot;
      if (!rawWs || !rawWs.trim()) {
        throw new Error('workspaceRoot is required when updating to a workspace-scoped memory.');
      }
      nextWorkspaceRoot = normalizeWorkspaceRoot(rawWs);
      nextWorkspaceKey = computeWorkspaceKey(nextWorkspaceRoot);
    }

    const nextTitle =
      patch.title !== undefined ? sanitizeMemoryField(patch.title, 120, true) : existing.title;
    if (!nextTitle) {
      throw new Error('Memory title cannot be empty.');
    }

    const nextContent =
      patch.content !== undefined
        ? sanitizeMemoryField(patch.content, 2000, false)
        : existing.content;
    if (!nextContent.trim()) {
      throw new Error('Memory content cannot be empty.');
    }

    let nextTriggerCondition: string | undefined;
    if (patch.triggerCondition === null) {
      nextTriggerCondition = undefined;
    } else if (patch.triggerCondition !== undefined) {
      nextTriggerCondition = sanitizeMemoryField(patch.triggerCondition, 300, false).trim() || undefined;
    } else {
      nextTriggerCondition = existing.triggerCondition;
    }

    const nextTags = patch.tags !== undefined ? sanitizeTags(patch.tags) : existing.tags;
    const nextRelatedFiles =
      patch.relatedFiles !== undefined ? sanitizeRelatedFiles(patch.relatedFiles) : existing.relatedFiles;
    const nextCategory = patch.category ?? existing.category;
    const nextPinned = patch.pinned !== undefined ? Boolean(patch.pinned) : existing.pinned;
    const nextConfidence =
      patch.confidence !== undefined
        ? clampConfidence(patch.confidence, existing.confidence)
        : existing.confidence;
    const nextStale = patch.stale !== undefined ? Boolean(patch.stale) : Boolean(existing.stale);

    let nextStaleReason: string | undefined;
    if (patch.staleReason === null) {
      nextStaleReason = undefined;
    } else if (patch.staleReason !== undefined) {
      nextStaleReason = patch.staleReason.trim() || undefined;
    } else {
      nextStaleReason = existing.staleReason;
    }

    let nextStaleCheckedAt: number | undefined;
    if (patch.staleCheckedAt === null) {
      nextStaleCheckedAt = undefined;
    } else if (patch.staleCheckedAt !== undefined) {
      nextStaleCheckedAt =
        typeof patch.staleCheckedAt === 'number' && Number.isFinite(patch.staleCheckedAt)
          ? patch.staleCheckedAt
          : existing.staleCheckedAt;
    } else {
      nextStaleCheckedAt = existing.staleCheckedAt;
    }

    let nextGitCommit: string | undefined;
    if (patch.gitCommit === null) {
      nextGitCommit = undefined;
    } else if (patch.gitCommit !== undefined) {
      nextGitCommit = patch.gitCommit.trim() || undefined;
    } else {
      nextGitCommit = existing.gitCommit;
    }

    let nextPromotedTo: string | undefined;
    if (patch.promotedTo === null) {
      nextPromotedTo = undefined;
    } else if (patch.promotedTo !== undefined) {
      nextPromotedTo = patch.promotedTo.trim() || undefined;
    } else {
      nextPromotedTo = existing.promotedTo;
    }

    const now = Date.now();

    const updated: MemoryItem = {
      id: existing.id,
      scope: nextScope,
      ...(nextWorkspaceRoot !== undefined ? { workspaceRoot: nextWorkspaceRoot } : {}),
      ...(nextWorkspaceKey !== undefined ? { workspaceKey: nextWorkspaceKey } : {}),
      category: nextCategory,
      title: nextTitle,
      content: nextContent,
      ...(nextTriggerCondition !== undefined ? { triggerCondition: nextTriggerCondition } : {}),
      tags: nextTags,
      relatedFiles: nextRelatedFiles,
      pinned: nextPinned,
      confidence: nextConfidence,
      source: existing.source,
      ...(existing.sourceSessionId !== undefined ? { sourceSessionId: existing.sourceSessionId } : {}),
      accessCount: existing.accessCount,
      ...(existing.lastAccessedAt !== undefined ? { lastAccessedAt: existing.lastAccessedAt } : {}),
      createdAt: existing.createdAt,
      updatedAt: now,
      stale: nextStale,
      ...(nextStaleReason !== undefined ? { staleReason: nextStaleReason } : {}),
      ...(nextStaleCheckedAt !== undefined ? { staleCheckedAt: nextStaleCheckedAt } : {}),
      ...(nextGitCommit !== undefined ? { gitCommit: nextGitCommit } : {}),
      ...(nextPromotedTo !== undefined ? { promotedTo: nextPromotedTo } : {}),
    };

    this.runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE memories SET
             scope = ?,
             workspace_root = ?,
             workspace_key = ?,
             category = ?,
             title = ?,
             content = ?,
             trigger_condition = ?,
             tags = ?,
             related_files = ?,
             pinned = ?,
             confidence = ?,
             updated_at = ?,
             stale = ?,
             stale_reason = ?,
             stale_checked_at = ?,
             git_commit = ?,
             promoted_to = ?
           WHERE id = ?`,
        )
        .run(
          updated.scope,
          updated.workspaceRoot ?? null,
          updated.workspaceKey ?? null,
          updated.category,
          updated.title,
          updated.content,
          updated.triggerCondition ?? null,
          JSON.stringify(updated.tags),
          JSON.stringify(updated.relatedFiles),
          updated.pinned ? 1 : 0,
          updated.confidence,
          updated.updatedAt,
          updated.stale ? 1 : 0,
          updated.staleReason ?? null,
          updated.staleCheckedAt ?? null,
          updated.gitCommit ?? null,
          updated.promotedTo ?? null,
          updated.id,
        );

      this.syncFtsRow(updated);
      this.prunePartition(updated.scope, updated.workspaceKey ?? null);
    });

    return updated;
  }

  public delete(id: string): boolean {
    return this.runInTransaction(() => {
      this.db.prepare('DELETE FROM memories_fts WHERE memory_id = ?').run(id);
      this.db.prepare('DELETE FROM memory_embeddings WHERE memory_id = ?').run(id);
      const info = this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
      return Number(info.changes) > 0;
    });
  }

  public search(options: MemorySearchOptions = {}): MemoryListResponse {
    const workspaceKey = options.workspaceRoot?.trim()
      ? computeWorkspaceKey(options.workspaceRoot)
      : null;

    const whereClauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (options.scope === 'global') {
      whereClauses.push("m.scope = 'global'");
    } else if (options.scope === 'workspace') {
      whereClauses.push("m.scope = 'workspace'");
      if (workspaceKey) {
        whereClauses.push('m.workspace_key = ?');
        params.push(workspaceKey);
      }
    } else if (workspaceKey) {
      whereClauses.push("(m.scope = 'global' OR (m.scope = 'workspace' AND m.workspace_key = ?))");
      params.push(workspaceKey);
    }

    if (options.category) {
      whereClauses.push('m.category = ?');
      params.push(options.category);
    }

    if (options.pinnedOnly) {
      whereClauses.push('m.pinned = 1');
    }

    if (options.excludeStale === true) {
      whereClauses.push('m.stale = 0');
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const trimmedQuery = options.query?.trim() ?? '';

    const passesJsFilters = (item: MemoryItem): boolean => {
      if (options.tags && options.tags.length > 0 && !doesTagsMatch(item, options.tags)) {
        return false;
      }
      if (options.relatedFile?.trim() && !doesRelatedFileMatch(item, options.relatedFile)) {
        return false;
      }
      return true;
    };

    let matchedItems: MemoryItem[] = [];

    if (trimmedQuery.length > 0) {
      const now = Date.now();
      const matchQuery = buildFtsMatchQuery(trimmedQuery);
      const scored: Array<{ item: MemoryItem; score: number }> = [];

      if (matchQuery !== null) {
        const ftsWhere =
          whereClauses.length > 0
            ? `WHERE memories_fts MATCH ? AND ${whereClauses.join(' AND ')}`
            : 'WHERE memories_fts MATCH ?';
        const rows = this.db
          .prepare(
            `SELECT m.*, (-bm25(memories_fts, 0.0, 5.0, 2.0, 4.0, 2.5)) AS bm25_score
             FROM memories_fts
             JOIN memories m ON m.id = memories_fts.memory_id
             ${ftsWhere}`,
          )
          .all(matchQuery, ...params) as Array<Record<string, unknown>>;

        for (const row of rows) {
          const item = mapRowToMemoryItem(row);
          if (!passesJsFilters(item)) continue;

          const relatedFileMatched = Boolean(
            options.relatedFile?.trim() && doesRelatedFileMatch(item, options.relatedFile),
          );
          const bm25Score = asNumber(row.bm25_score, 0);
          const ageDays = Math.max(0, (now - item.updatedAt) / 86_400_000);
          const recencyBoost = 0.6 * Math.exp(-ageDays / 30);
          const accessBoost = Math.min(1.0, Math.log1p(Math.max(0, item.accessCount)) * 0.25);
          const score =
            bm25Score +
            (item.pinned ? 2.0 : 0) +
            (item.scope === 'workspace' ? 0.5 : 0) +
            (relatedFileMatched ? 3.0 : 0) +
            item.confidence * 0.5 +
            recencyBoost +
            accessBoost +
            (item.stale ? -1.5 : 0);

          scored.push({ item, score });
        }
      }

      if (scored.length === 0) {
        const fallbackRows = this.db
          .prepare(`SELECT m.* FROM memories m ${whereSql}`)
          .all(...params) as Array<Record<string, unknown>>;

        const qLower = trimmedQuery.toLowerCase();
        const qNormPath = qLower.replace(/\\/g, '/');
        const qTerms = qLower.split(/\s+/).filter(Boolean);

        for (const row of fallbackRows) {
          const item = mapRowToMemoryItem(row);
          if (!passesJsFilters(item)) continue;

          const titleLower = item.title.toLowerCase();
          const contentLower = [item.content, item.triggerCondition ?? ''].join('\n').toLowerCase();
          const tagsLower = item.tags.join(' ').toLowerCase();
          const filesLower = item.relatedFiles.join(' ').toLowerCase().replace(/\\/g, '/');
          const haystack = `${titleLower}\n${contentLower}\n${tagsLower}\n${filesLower}`;

          const exactSubstr = haystack.includes(qLower) || haystack.includes(qNormPath);
          const allTermsMatch =
            qTerms.length > 1 && qTerms.every((term) => haystack.includes(term));

          if (!exactSubstr && !allTermsMatch) continue;

          const relatedFileMatched = Boolean(
            options.relatedFile?.trim() && doesRelatedFileMatch(item, options.relatedFile),
          );
          const ageDays = Math.max(0, (now - item.updatedAt) / 86_400_000);
          const recencyBoost = 0.6 * Math.exp(-ageDays / 30);
          const accessBoost = Math.min(1.0, Math.log1p(Math.max(0, item.accessCount)) * 0.25);
          const score =
            (titleLower.includes(qLower) ? 5.0 : 0) +
            (tagsLower.includes(qLower) ? 4.0 : 0) +
            (filesLower.includes(qNormPath) ? 2.5 : 0) +
            (contentLower.includes(qLower) ? 2.0 : 0) +
            (allTermsMatch && !exactSubstr ? 1.0 : 0) +
            (item.pinned ? 2.0 : 0) +
            (item.scope === 'workspace' ? 0.5 : 0) +
            (relatedFileMatched ? 3.0 : 0) +
            item.confidence * 0.5 +
            recencyBoost +
            accessBoost +
            (item.stale ? -1.5 : 0);

          scored.push({ item, score });
        }
      }

      scored.sort((a, b) => b.score - a.score || b.item.updatedAt - a.item.updatedAt);
      matchedItems = scored.map((s) => s.item);
    } else {
      const rows = this.db
        .prepare(`SELECT m.* FROM memories m ${whereSql} ORDER BY m.pinned DESC, m.updated_at DESC`)
        .all(...params) as Array<Record<string, unknown>>;

      for (const row of rows) {
        const item = mapRowToMemoryItem(row);
        if (passesJsFilters(item)) {
          matchedItems.push(item);
        }
      }
    }

    const total = matchedItems.length;
    const offset = Math.max(0, options.offset ?? 0);
    const limit = options.limit !== undefined ? Math.max(0, options.limit) : 50;
    const paged = limit === 0 ? [] : matchedItems.slice(offset, offset + limit);

    if (options.recordAccess === true && paged.length > 0) {
      const now = Date.now();
      this.runInTransaction(() => {
        const stmt = this.db.prepare(
          'UPDATE memories SET access_count = access_count + 1, last_accessed_at = ? WHERE id = ?',
        );
        for (const item of paged) {
          stmt.run(now, item.id);
          item.accessCount += 1;
          item.lastAccessedAt = now;
        }
      });
    }

    const stats = this.getStats(options.workspaceRoot);

    return {
      memories: paged,
      total,
      stats,
    };
  }

  public getStats(workspaceRoot?: string): MemoryStats {
    const workspaceKey = workspaceRoot?.trim() ? computeWorkspaceKey(workspaceRoot) : null;

    const globalRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM memories WHERE scope = 'global'")
      .get() as Record<string, unknown> | undefined;
    const globalCount = asNumber(globalRow?.cnt, 0);

    let workspaceCount = 0;
    let pinnedCount = 0;

    if (workspaceKey) {
      const wsRow = this.db
        .prepare("SELECT COUNT(*) AS cnt FROM memories WHERE scope = 'workspace' AND workspace_key = ?")
        .get(workspaceKey) as Record<string, unknown> | undefined;
      workspaceCount = asNumber(wsRow?.cnt, 0);

      const pinRow = this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM memories
           WHERE pinned = 1 AND (scope = 'global' OR (scope = 'workspace' AND workspace_key = ?))`,
        )
        .get(workspaceKey) as Record<string, unknown> | undefined;
      pinnedCount = asNumber(pinRow?.cnt, 0);
    } else {
      const wsRow = this.db
        .prepare("SELECT COUNT(*) AS cnt FROM memories WHERE scope = 'workspace'")
        .get() as Record<string, unknown> | undefined;
      workspaceCount = asNumber(wsRow?.cnt, 0);

      const pinRow = this.db
        .prepare('SELECT COUNT(*) AS cnt FROM memories WHERE pinned = 1')
        .get() as Record<string, unknown> | undefined;
      pinnedCount = asNumber(pinRow?.cnt, 0);
    }

    return {
      total: globalCount + workspaceCount,
      globalCount,
      workspaceCount,
      pinnedCount,
    };
  }

  public recordAccessByIds(ids: string[]): void {
    if (ids.length === 0) return;
    const now = Date.now();
    this.runInTransaction(() => {
      const stmt = this.db.prepare(
        'UPDATE memories SET access_count = access_count + 1, last_accessed_at = ? WHERE id = ?',
      );
      for (const id of ids) {
        stmt.run(now, id);
      }
    });
  }

  public upsertEmbedding(memoryId: string, model: string, vector: Float32Array): void {
    const bytes = new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO memory_embeddings (memory_id, model, dimensions, vector, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(memory_id) DO UPDATE SET
           model = excluded.model,
           dimensions = excluded.dimensions,
           vector = excluded.vector,
           updated_at = excluded.updated_at`,
      )
      .run(memoryId, model, vector.length, bytes, now);
  }

  public getAllEmbeddingsForScope(
    model: string,
    scope: MemoryScope | 'all',
    workspaceKey: string | null,
    filters?: {
      category?: MemoryCategory;
      pinnedOnly?: boolean;
      excludeStale?: boolean;
    },
  ): Array<{ memoryId: string; vector: Float32Array }> {
    const whereClauses: string[] = ['e.model = ?'];
    const params: SQLInputValue[] = [model];

    if (scope === 'global') {
      whereClauses.push("m.scope = 'global'");
    } else if (scope === 'workspace') {
      whereClauses.push("m.scope = 'workspace'");
      if (workspaceKey) {
        whereClauses.push('m.workspace_key = ?');
        params.push(workspaceKey);
      }
    } else if (workspaceKey) {
      whereClauses.push("(m.scope = 'global' OR (m.scope = 'workspace' AND m.workspace_key = ?))");
      params.push(workspaceKey);
    }

    if (filters?.category) {
      whereClauses.push('m.category = ?');
      params.push(filters.category);
    }
    if (filters?.pinnedOnly) {
      whereClauses.push('m.pinned = 1');
    }
    if (filters?.excludeStale === true) {
      whereClauses.push('m.stale = 0');
    }

    const rows = this.db
      .prepare(
        `SELECT e.memory_id, e.vector
         FROM memory_embeddings e
         JOIN memories m ON m.id = e.memory_id
         WHERE ${whereClauses.join(' AND ')}`,
      )
      .all(...params) as Array<Record<string, unknown>>;

    const result: Array<{ memoryId: string; vector: Float32Array }> = [];
    for (const row of rows) {
      const memoryId = asString(row.memory_id);
      const bytes = row.vector;
      if (!memoryId || !(bytes instanceof Uint8Array)) continue;
      if (bytes.byteLength === 0 || bytes.byteLength % 4 !== 0) continue;
      const vector = new Float32Array(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      );
      result.push({ memoryId, vector });
    }
    return result;
  }

  public listIdsNeedingEmbedding(
    model: string,
    workspaceRoot?: string,
    limit = 100,
  ): MemoryItem[] {
    const workspaceKey = workspaceRoot?.trim() ? computeWorkspaceKey(workspaceRoot) : null;
    const whereClauses: string[] = [
      '(e.memory_id IS NULL OR e.model != ? OR e.updated_at < m.updated_at)',
    ];
    const params: SQLInputValue[] = [model];

    if (workspaceKey) {
      whereClauses.push("(m.scope = 'global' OR (m.scope = 'workspace' AND m.workspace_key = ?))");
      params.push(workspaceKey);
    }

    const boundedLimit = Math.max(1, limit);
    params.push(boundedLimit);

    const rows = this.db
      .prepare(
        `SELECT m.*
         FROM memories m
         LEFT JOIN memory_embeddings e ON e.memory_id = m.id
         WHERE ${whereClauses.join(' AND ')}
         ORDER BY m.updated_at DESC
         LIMIT ?`,
      )
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map((row) => mapRowToMemoryItem(row));
  }

  public listWorkspaceMemoriesWithFiles(workspaceRoot: string): MemoryItem[] {
    const workspaceKey = computeWorkspaceKey(workspaceRoot);
    const rows = this.db
      .prepare(
        `SELECT * FROM memories
         WHERE scope = 'workspace' AND workspace_key = ? AND related_files != '[]'`,
      )
      .all(workspaceKey) as Array<Record<string, unknown>>;

    return rows.map((row) => mapRowToMemoryItem(row));
  }

  public listActiveMemoriesWithFiles(workspaceRoot: string): MemoryItem[] {
    const workspaceKey = workspaceRoot.trim() ? computeWorkspaceKey(workspaceRoot) : null;
    if (workspaceKey) {
      const rows = this.db
        .prepare(
          `SELECT * FROM memories
           WHERE stale = 0
             AND related_files != '[]'
             AND (scope = 'global' OR (scope = 'workspace' AND workspace_key = ?))`,
        )
        .all(workspaceKey) as Array<Record<string, unknown>>;
      return rows.map((row) => mapRowToMemoryItem(row));
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM memories
         WHERE stale = 0
           AND related_files != '[]'
           AND scope = 'global'`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => mapRowToMemoryItem(row));
  }

  public markStale(
    id: string,
    stale: boolean,
    reason?: string | null,
  ): MemoryItem | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const now = Date.now();
    const cleanedReason = stale && reason ? reason.trim() || null : null;

    this.db
      .prepare(
        `UPDATE memories
         SET stale = ?, stale_reason = ?, stale_checked_at = ?
         WHERE id = ?`,
      )
      .run(stale ? 1 : 0, cleanedReason, now, id);

    return this.getById(id);
  }

  public verifyMemory(id: string, gitCommit?: string): MemoryItem | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const now = Date.now();
    const cleanedCommit = gitCommit?.trim();

    if (cleanedCommit) {
      this.db
        .prepare(
          `UPDATE memories
           SET stale = 0, stale_reason = NULL, stale_checked_at = ?, git_commit = ?
           WHERE id = ?`,
        )
        .run(now, cleanedCommit, id);
    } else {
      this.db
        .prepare(
          `UPDATE memories
           SET stale = 0, stale_reason = NULL, stale_checked_at = ?
           WHERE id = ?`,
        )
        .run(now, id);
    }

    return this.getById(id);
  }

  public setPromotedTo(id: string, promotedTo: string): MemoryItem | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const cleaned = promotedTo.trim() || null;
    this.db
      .prepare('UPDATE memories SET promoted_to = ? WHERE id = ?')
      .run(cleaned, id);

    return this.getById(id);
  }

  public getMeta(key: string): string | null {
    const row = this.db
      .prepare('SELECT value FROM memory_meta WHERE key = ?')
      .get(key) as Record<string, unknown> | undefined;
    return typeof row?.value === 'string' ? row.value : null;
  }

  public setMeta(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO memory_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  public close(): void {
    if (this.ownsDb) {
      this.db.close();
    }
  }
}
