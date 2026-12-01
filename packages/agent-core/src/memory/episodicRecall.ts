import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { EpisodicRecallItem } from '@harni/types';
import { normalizeWorkspaceRoot, tokenizeForFts } from './memoryTokenizer.js';

export interface EpisodicRecallOptions {
  query: string;
  workspaceRoot?: string;
  excludeSessionId?: string;
  limit?: number;
}

const MAX_SCAN_MESSAGES = 2000;
const MAX_HITS_PER_SESSION = 2;
const MAX_SNIPPET_CHARS = 260;

function asString(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function asNumber(val: unknown, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function normalizePathForCompare(rawPath: string): string {
  const normalized = normalizeWorkspaceRoot(rawPath);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function buildCenteredSnippet(content: string, query: string, tokens: string[]): string {
  const compact = content.replace(/\s+/g, ' ').trim();
  if (compact.length <= MAX_SNIPPET_CHARS) {
    return compact;
  }

  const lower = compact.toLowerCase();
  const rawQueryLower = query.trim().toLowerCase();
  let matchIdx = rawQueryLower ? lower.indexOf(rawQueryLower) : -1;

  if (matchIdx === -1) {
    for (const tok of tokens) {
      const idx = lower.indexOf(tok.toLowerCase());
      if (idx !== -1) {
        matchIdx = idx;
        break;
      }
    }
  }

  if (matchIdx === -1) {
    return `${compact.slice(0, MAX_SNIPPET_CHARS - 1)}…`;
  }

  const halfWindow = Math.floor((MAX_SNIPPET_CHARS - 2) / 2);
  let start = Math.max(0, matchIdx - halfWindow);
  let end = start + MAX_SNIPPET_CHARS - 2;

  if (end > compact.length) {
    end = compact.length;
    start = Math.max(0, end - (MAX_SNIPPET_CHARS - 2));
  }

  const prefix = start > 0 ? '…' : '';
  const suffix = end < compact.length ? '…' : '';
  const slice = compact.slice(start, end).trim();
  const combined = `${prefix}${slice}${suffix}`;
  return combined.length <= MAX_SNIPPET_CHARS
    ? combined
    : `${combined.slice(0, MAX_SNIPPET_CHARS - 1)}…`;
}

/**
 * Searches past chat session transcripts (`sessions` + `messages`) for episodic recall.
 */
export class EpisodicRecallService {
  constructor(private readonly db: DatabaseSync) {}

  public hasSessionTables(): boolean {
    const rows = this.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('sessions', 'messages')",
      )
      .all() as Array<Record<string, unknown>>;
    const names = new Set(rows.map((r) => asString(r.name)));
    return names.has('sessions') && names.has('messages');
  }

  private hasFoldersTable(): boolean {
    const row = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'folders'")
      .get() as Record<string, unknown> | undefined;
    return Boolean(row && asString(row.name) === 'folders');
  }

  private findMatchingFolderIds(workspaceRoot: string): string[] {
    if (!this.hasFoldersTable()) return [];
    const targetNorm = normalizePathForCompare(workspaceRoot);
    const rows = this.db
      .prepare('SELECT id, path FROM folders WHERE path IS NOT NULL')
      .all() as Array<Record<string, unknown>>;

    const ids: string[] = [];
    for (const row of rows) {
      const folderPath = asString(row.path).trim();
      const folderId = asString(row.id).trim();
      if (!folderPath || !folderId) continue;
      if (normalizePathForCompare(folderPath) === targetNorm) {
        ids.push(folderId);
      }
    }
    return ids;
  }

  public searchEpisodes(options: EpisodicRecallOptions): EpisodicRecallItem[] {
    const trimmedQuery = options.query?.trim() ?? '';
    if (!trimmedQuery || !this.hasSessionTables()) {
      return [];
    }

    const rawTokens = tokenizeForFts(trimmedQuery)
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean);
    const queryTokens = Array.from(
      new Set(
        rawTokens.length > 0
          ? rawTokens
          : trimmedQuery.toLowerCase().split(/\s+/).filter(Boolean),
      ),
    );
    if (queryTokens.length === 0) {
      return [];
    }

    const limit = Math.min(15, Math.max(1, options.limit ?? 5));
    const whereClauses: string[] = ["m.role IN ('user', 'assistant')"];
    const params: SQLInputValue[] = [];

    if (options.excludeSessionId?.trim()) {
      whereClauses.push('m.session_id != ?');
      params.push(options.excludeSessionId.trim());
    }

    if (options.workspaceRoot?.trim()) {
      const matchingFolderIds = this.findMatchingFolderIds(options.workspaceRoot);
      if (matchingFolderIds.length === 0) {
        return [];
      }
      const placeholders = matchingFolderIds.map(() => '?').join(', ');
      whereClauses.push(`s.folder_id IN (${placeholders})`);
      params.push(...matchingFolderIds);
    }

    const rows = this.db
      .prepare(
        `SELECT m.id AS message_id, m.session_id, m.role, m.content, m.timestamp, s.title AS session_title
         FROM messages m
         JOIN sessions s ON s.id = m.session_id
         WHERE ${whereClauses.join(' AND ')}
         ORDER BY m.timestamp DESC
         LIMIT ?`,
      )
      .all(...params, MAX_SCAN_MESSAGES) as Array<Record<string, unknown>>;

    const rawQueryLower = trimmedQuery.toLowerCase();
    const candidates: EpisodicRecallItem[] = [];

    for (const row of rows) {
      const content = asString(row.content);
      if (!content.trim()) continue;

      const sessionTitle = asString(row.session_title, 'Untitled Session');
      const roleRaw = asString(row.role);
      if (roleRaw !== 'user' && roleRaw !== 'assistant') continue;

      const contentTokenSet = new Set(
        tokenizeForFts(content).split(/\s+/).filter(Boolean),
      );
      const titleTokenSet = new Set(
        tokenizeForFts(sessionTitle).split(/\s+/).filter(Boolean),
      );

      let contentHits = 0;
      let titleHits = 0;
      for (const tok of queryTokens) {
        if (contentTokenSet.has(tok)) contentHits++;
        if (titleTokenSet.has(tok)) titleHits++;
      }

      const contentLower = content.toLowerCase();
      const titleLower = sessionTitle.toLowerCase();
      const exactContentMatch = contentLower.includes(rawQueryLower);
      const exactTitleMatch = titleLower.includes(rawQueryLower);

      if (contentHits === 0 && titleHits === 0 && !exactContentMatch && !exactTitleMatch) {
        continue;
      }

      const score =
        contentHits * 1.0 +
        titleHits * 1.5 +
        (exactContentMatch ? 2.0 : 0) +
        (exactTitleMatch ? 2.5 : 0);

      candidates.push({
        sessionId: asString(row.session_id),
        sessionTitle,
        messageId: asString(row.message_id),
        role: roleRaw,
        snippet: buildCenteredSnippet(content, trimmedQuery, queryTokens),
        timestamp: asNumber(row.timestamp, 0),
        score,
      });
    }

    candidates.sort((a, b) => b.score - a.score || b.timestamp - a.timestamp);

    const results: EpisodicRecallItem[] = [];
    const hitsBySession = new Map<string, number>();

    for (const item of candidates) {
      const currentCount = hitsBySession.get(item.sessionId) ?? 0;
      if (currentCount >= MAX_HITS_PER_SESSION) continue;
      hitsBySession.set(item.sessionId, currentCount + 1);
      results.push(item);
      if (results.length >= limit) break;
    }

    return results;
  }
}
