import type { FileNode } from '@harni/types';

export interface WorkspaceFileMention {
  path: string;
  name: string;
  type: 'file' | 'directory';
}

export interface AtMentionMatch {
  startIndex: number;
  endIndex: number;
  query: string;
}

/**
 * Detects an active `@` file mention at the current cursor position.
 * `@` must be at index 0 or immediately preceded by whitespace, with no whitespace
 * between `@` and `cursorPos`. Emails such as `foo@bar.com` return `null`.
 */
export function detectAtMention(text: string, cursorPos: number): AtMentionMatch | null {
  if (!text) return null;
  const clampedCursor = Math.max(0, Math.min(cursorPos, text.length));
  const beforeCursor = text.slice(0, clampedCursor);
  const lastAt = beforeCursor.lastIndexOf('@');
  if (lastAt === -1) return null;

  if (lastAt > 0 && !/\s/.test(beforeCursor[lastAt - 1]!)) {
    return null;
  }

  const query = beforeCursor.slice(lastAt + 1);
  if (/\s/.test(query)) {
    return null;
  }

  return {
    startIndex: lastAt,
    endIndex: clampedCursor,
    query,
  };
}

/**
 * Removes the matched `@query` token cleanly without leaving double spaces.
 */
export function removeAtMentionToken(text: string, match: AtMentionMatch): string {
  const before = text.slice(0, match.startIndex);
  const after = text.slice(match.endIndex);

  if (before.endsWith(' ') && after.startsWith(' ')) {
    return before + after.slice(1);
  }
  if (before.length === 0 && after.startsWith(' ')) {
    return after.replace(/^ +/, '');
  }
  return before + after;
}

/**
 * Flattens a hierarchical FileNode[] tree into a flat list of POSIX-normalized mentions.
 */
export function flattenFileTree(nodes: FileNode[]): WorkspaceFileMention[] {
  const result: WorkspaceFileMention[] = [];
  const visit = (list: FileNode[]): void => {
    for (const node of list) {
      const normalizedPath = node.path.replace(/\\/g, '/').replace(/^\/+/, '');
      if (normalizedPath) {
        result.push({
          path: normalizedPath,
          name: node.name,
          type: node.type,
        });
      }
      if (node.children && node.children.length > 0) {
        visit(node.children);
      }
    }
  };
  visit(nodes);
  return result;
}

/**
 * Deduplicates by POSIX path, filters by query, and ranks:
 * filename startsWith > filename includes > path includes.
 */
export function filterFileMentions(
  items: WorkspaceFileMention[],
  query: string,
  limit = 30,
): WorkspaceFileMention[] {
  const dedupedMap = new Map<string, WorkspaceFileMention>();
  for (const item of items) {
    const normalizedPath = item.path.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalizedPath) continue;
    if (!dedupedMap.has(normalizedPath)) {
      dedupedMap.set(normalizedPath, {
        ...item,
        path: normalizedPath,
      });
    }
  }

  const deduped = Array.from(dedupedMap.values());
  const q = query.trim().toLowerCase();
  if (!q) {
    return deduped.slice(0, limit);
  }

  const ranked: Array<{ item: WorkspaceFileMention; rank: number }> = [];
  for (const item of deduped) {
    const nameLower = item.name.toLowerCase();
    const pathLower = item.path.toLowerCase();
    if (nameLower.startsWith(q)) {
      ranked.push({ item, rank: 0 });
    } else if (nameLower.includes(q)) {
      ranked.push({ item, rank: 1 });
    } else if (pathLower.includes(q)) {
      ranked.push({ item, rank: 2 });
    }
  }

  ranked.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.item.path.length !== b.item.path.length) {
      return a.item.path.length - b.item.path.length;
    }
    return a.item.path.localeCompare(b.item.path);
  });

  return ranked.slice(0, limit).map((entry) => entry.item);
}
