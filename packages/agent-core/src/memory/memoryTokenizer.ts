import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { stripTrailingChars } from '@harni/types';
import { redactSecrets } from '../utils/secretGuard.js';

const ENGLISH_STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'is',
  'of',
  'to',
  'and',
  'or',
  'in',
  'on',
  'for',
  'with',
  'how',
  'what',
]);

/**
 * Resolves a workspace root path and strips trailing separators while preserving
 * filesystem roots (e.g. `/` or `C:\`).
 */
export function normalizeWorkspaceRoot(rootPath: string): string {
  const resolved = path.resolve(rootPath);
  const parsed = path.parse(resolved);
  if (resolved === parsed.root) {
    return resolved;
  }
  return stripTrailingChars(resolved, '/\\');
}

/**
 * Computes a deterministic 12-char workspace partition key.
 * On Windows, path casing is normalized to lowercase before hashing.
 */
export function computeWorkspaceKey(
  rootPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const normalized = normalizeWorkspaceRoot(rootPath);
  const hashInput = platform === 'win32' ? normalized.toLowerCase() : normalized;
  return crypto.createHash('sha1').update(hashInput).digest('hex').slice(0, 12);
}

/**
 * Tokenizes text into FTS5-friendly space-separated tokens:
 * - Lowercases input
 * - Extracts ASCII/digit words (len >= 2, excluding standard English stopwords; preserves 2-char tech tokens like ts, js, ui, db, ci, go, id, os, ws)
 * - Extracts CJK character runs as overlapping bigrams, with single-char fallback for 1-char runs
 */
export function tokenizeForFts(text: string): string {
  if (!text) return '';
  const tokens: string[] = [];

  const rawAsciiWords = text.split(/[^A-Za-z0-9]+/);
  for (const rawWord of rawAsciiWords) {
    if (!rawWord) continue;
    const wordLower = rawWord.toLowerCase();
    if (wordLower.length >= 2 && !ENGLISH_STOPWORDS.has(wordLower)) {
      tokens.push(wordLower);
    }

    const splitCamel = rawWord
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .toLowerCase()
      .split(/\s+/);
    if (splitCamel.length > 1) {
      for (const sub of splitCamel) {
        if (sub.length >= 2 && sub !== wordLower && !ENGLISH_STOPWORDS.has(sub)) {
          tokens.push(sub);
        }
      }
    }
  }

  const lower = text.toLowerCase();
  const cjkRuns = lower.match(/[\u4e00-\u9fff\u3400-\u4dbf]+/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      if (run.length === 1) {
        tokens.push(run);
      } else {
        for (let i = 0; i < run.length - 1; i++) {
          tokens.push(run.slice(i, i + 2));
        }
      }
    }
  }

  return tokens.join(' ');
}

/**
 * Builds a safe FTS5 MATCH query string from raw user/agent search input.
 * Each token is double-quoted and joined with ` OR ` so FTS5 operators cannot trigger syntax errors.
 */
export function buildFtsMatchQuery(rawQuery: string): string | null {
  const tokenized = tokenizeForFts(rawQuery);
  if (!tokenized) return null;

  const uniqueTokens: string[] = [];
  const seen = new Set<string>();

  for (const rawTok of tokenized.split(/\s+/)) {
    const clean = rawTok.replace(/"/g, '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    uniqueTokens.push(`"${clean}"`);
    if (uniqueTokens.length >= 24) break;
  }

  return uniqueTokens.length > 0 ? uniqueTokens.join(' OR ') : null;
}

/**
 * Redacts common API keys, tokens, and PEM private key blocks from memory text.
 */
export function redactSensitiveContent(value: string): string {
  if (!value) return value;

  return redactSecrets(value)
    .text.replace(/\[REDACTED:[a-z0-9-]+\]/gi, '[REDACTED]')
    .replace(/\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g, '[REDACTED]')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, '[REDACTED]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{30,}\b/g, '[REDACTED]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED]')
    .replace(/\bBearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{16,}\b/gi, 'Bearer [REDACTED]');
}

/**
 * Sanitizes a memory field: redacts secrets, strips control characters,
 * optionally flattens to a single line, collapses `====` headers, and truncates to `maxLen`.
 */
export function sanitizeMemoryField(
  value: string,
  maxLen: number,
  singleLine = false,
): string {
  let s = redactSensitiveContent(value);
  s = s.replace(/[\x00-\x08\x0B-\x1F\x7F]/g, '');
  if (singleLine) {
    s = s.replace(/[\r\n\t]+/g, ' ').trim();
  }
  s = s.replace(/={4,}/g, '==');
  if (s.length > maxLen) {
    s = s.slice(0, maxLen) + '…';
  }
  return s;
}
