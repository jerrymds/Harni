import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { matchPathGlob, stripLeadingChars, stripTrailingChars } from '@harni/types';
import { isRelativeOutside, resolveRealTargetPathSync } from './pathSecurity.js';

export interface SecretGuardOptions {
  /** 是否啟用 SecretGuard（預設 true） */
  enabled?: boolean;
  /** 是否阻擋預設敏感檔案模式（預設 true） */
  blockDefaultSecrets?: boolean;
  /** 是否套用 .harniignore（預設 true） */
  respectHarniignore?: boolean;
  /** 是否於列舉/搜尋時套用 .gitignore（預設 true） */
  respectGitignoreOnDiscovery?: boolean;
  /** 是否於 read_file/write_file/edit_file 時亦阻擋 .gitignore 命中檔案（預設 false，避免影響讀取建置 log） */
  blockGitignoredOnDirectAccess?: boolean;
  /** 額外自訂阻擋規則（glob / 檔名） */
  extraDenyPatterns?: string[];
  /** 額外自訂放行規則（優先於預設阻擋） */
  extraAllowPatterns?: string[];
  /** 是否允許 .harniignore 的 !pattern 否定規則覆寫預設敏感檔案保護（預設 true；無人值守自動化設為 false） */
  allowIgnoreNegationOverride?: boolean;
}

export type SecretCheckMode = 'read' | 'write' | 'discover';

export interface SecretCheckResult {
  blocked: boolean;
  reason?: 'default-secret' | 'harniignore' | 'gitignore' | 'custom-deny';
  matchedPattern?: string;
  message?: string;
}

export interface RedactSecretsResult {
  text: string;
  redactionCount: number;
  matchedTypes: string[];
}

interface ParsedIgnoreRule {
  raw: string;
  pattern: string;
  negated: boolean;
  dirOnly: boolean;
  anchored: boolean;
  caseSensitive: boolean;
}

const MAX_WORKSPACE_CACHE_ENTRIES = 64;

interface CachedWorkspaceRules {
  harniignoreMtimeMs: number | null;
  harniignoreRules: ParsedIgnoreRule[];
  gitignoreMtimeMs: number | null;
  gitignoreRules: ParsedIgnoreRule[];
}

const DEFAULT_SECRET_EXTENSIONS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.kdbx',
  '.ovpn',
  '.ppk',
]);

const DEFAULT_SECRET_EXACT_NAMES = new Set([
  '.env',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.htpasswd',
  'credentials.json',
  'secrets.json',
  'secrets.yaml',
  'secrets.yml',
]);

const DEFAULT_ALLOW_TEMPLATES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.dist',
]);

const DEFAULT_ALLOW_SUFFIXES = [
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.dist',
];

function normalizeRelativePath(inputPath: string): string {
  let normalized = inputPath.replace(/\\/g, '/').trim();
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  while (normalized.startsWith('/')) {
    normalized = normalized.slice(1);
  }
  while (normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  return normalized === '.' ? '' : normalized;
}

function parseIgnoreRule(
  rawLine: string,
  allowNegation: boolean,
  caseSensitive = process.platform !== 'win32',
): ParsedIgnoreRule | null {
  let line = rawLine.trim();
  if (!line || line.startsWith('#')) {
    return null;
  }

  if (line.startsWith('\\#') || line.startsWith('\\!')) {
    line = line.slice(1);
  }

  let negated = false;
  if (allowNegation && line.startsWith('!')) {
    negated = true;
    line = line.slice(1).trim();
    if (!line) return null;
  }

  let pattern = line.replace(/\\/g, '/');
  let dirOnly = false;
  if (pattern.endsWith('/')) {
    dirOnly = true;
    pattern = stripTrailingChars(pattern, '/');
    if (!pattern) return null;
  }

  let anchored = false;
  if (pattern.startsWith('/')) {
    anchored = true;
    pattern = stripLeadingChars(pattern, '/');
    if (!pattern) return null;
  } else if (pattern.includes('/')) {
    anchored = true;
  }

  return {
    raw: rawLine.trim(),
    pattern,
    negated,
    dirOnly,
    anchored,
    caseSensitive,
  };
}

function parseIgnoreFileContent(content: string, allowNegation = true): ParsedIgnoreRule[] {
  const rules: ParsedIgnoreRule[] = [];
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const parsed = parseIgnoreRule(line, allowNegation);
    if (parsed) {
      rules.push(parsed);
    }
  }
  return rules;
}

function getAncestorDirectories(relPath: string): string[] {
  const parts = relPath.split('/').filter(Boolean);
  const ancestors: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    ancestors.push(parts.slice(0, i).join('/'));
  }
  return ancestors;
}

function matchesCandidate(rule: ParsedIgnoreRule, candidate: string): boolean {
  if (rule.anchored) {
    return matchPathGlob(rule.pattern, candidate, rule.caseSensitive);
  }
  const base = path.posix.basename(candidate);
  return (
    matchPathGlob(rule.pattern, base, rule.caseSensitive) ||
    matchPathGlob(rule.pattern, candidate, rule.caseSensitive)
  );
}

function ruleMatchesPath(
  rule: ParsedIgnoreRule,
  relPath: string,
  isDirectory: boolean,
): boolean {
  const ancestors = getAncestorDirectories(relPath);

  if (rule.dirOnly) {
    const dirCandidates = isDirectory ? [...ancestors, relPath] : ancestors;
    for (const cand of dirCandidates) {
      if (matchesCandidate(rule, cand)) {
        return true;
      }
    }
    return false;
  }

  if (matchesCandidate(rule, relPath)) {
    return true;
  }

  for (const cand of ancestors) {
    if (matchesCandidate(rule, cand)) {
      return true;
    }
  }

  return false;
}

function evaluateIgnoreRules(
  rules: ParsedIgnoreRule[],
  relPath: string,
  isDirectory: boolean,
): { blocked: boolean; matchedPattern: string } | null {
  let decision: { blocked: boolean; matchedPattern: string } | null = null;
  for (const rule of rules) {
    if (ruleMatchesPath(rule, relPath, isDirectory)) {
      decision = {
        blocked: !rule.negated,
        matchedPattern: rule.raw,
      };
    }
  }
  return decision;
}

function matchDefaultSecretPattern(relPath: string, isDirectory: boolean): string | null {
  if (isDirectory) {
    return null;
  }

  const baseName = path.posix.basename(relPath).toLowerCase();
  if (!baseName) {
    return null;
  }

  // 1. Default allowlisted template files
  if (
    DEFAULT_ALLOW_TEMPLATES.has(baseName) ||
    DEFAULT_ALLOW_SUFFIXES.some((suffix) => baseName.endsWith(suffix))
  ) {
    return null;
  }

  // 2. .env and .env.*
  if (baseName === '.env') {
    return '.env';
  }
  if (baseName.startsWith('.env.')) {
    return '.env.*';
  }

  // 3. Key / credential file extensions
  const ext = path.posix.extname(baseName);
  if (ext && DEFAULT_SECRET_EXTENSIONS.has(ext)) {
    return `*${ext}`;
  }

  // 4. Common credential filenames
  if (DEFAULT_SECRET_EXACT_NAMES.has(baseName)) {
    return baseName;
  }
  if (baseName.startsWith('service-account') && baseName.endsWith('.json')) {
    return 'service-account*.json';
  }

  return null;
}

async function readIgnoreFileIfChanged(
  filePath: string,
  prevMtimeMs: number | null | undefined,
  prevRules: ParsedIgnoreRule[] | undefined,
): Promise<{ mtimeMs: number | null; rules: ParsedIgnoreRule[] }> {
  try {
    const stat = await fs.stat(filePath);
    if (prevMtimeMs === stat.mtimeMs && prevRules) {
      return { mtimeMs: prevMtimeMs, rules: prevRules };
    }
    const content = await fs.readFile(filePath, 'utf-8');
    return {
      mtimeMs: stat.mtimeMs,
      rules: parseIgnoreFileContent(content, true),
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { mtimeMs: null, rules: [] };
    }
    return { mtimeMs: null, rules: [] };
  }
}

export function matchDefaultSecretPath(relativePath: string, isDirectory = false): string | null {
  const normalized = normalizeRelativePath(relativePath);
  if (!normalized) return null;
  return matchDefaultSecretPattern(normalized, isDirectory);
}

export class SecretGuard {
  private readonly enabled: boolean;
  private readonly blockDefaultSecrets: boolean;
  private readonly respectHarniignore: boolean;
  private readonly respectGitignoreOnDiscovery: boolean;
  private readonly blockGitignoredOnDirectAccess: boolean;
  private readonly allowIgnoreNegationOverride: boolean;
  private readonly extraDenyRules: ParsedIgnoreRule[];
  private readonly extraAllowRules: ParsedIgnoreRule[];
  private readonly workspaceCache = new Map<string, CachedWorkspaceRules>();
  private lastLoadedWorkspaceRoot: string | null = null;

  constructor(options: SecretGuardOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.blockDefaultSecrets = options.blockDefaultSecrets ?? true;
    this.respectHarniignore = options.respectHarniignore ?? true;
    this.respectGitignoreOnDiscovery = options.respectGitignoreOnDiscovery ?? true;
    this.blockGitignoredOnDirectAccess = options.blockGitignoredOnDirectAccess ?? false;
    this.allowIgnoreNegationOverride = options.allowIgnoreNegationOverride ?? true;

    this.extraDenyRules = (options.extraDenyPatterns ?? [])
      .map((p) => parseIgnoreRule(p, false))
      .filter((r): r is ParsedIgnoreRule => r !== null);

    this.extraAllowRules = (options.extraAllowPatterns ?? [])
      .map((p) => parseIgnoreRule(p, false))
      .filter((r): r is ParsedIgnoreRule => r !== null);
  }

  /** 載入並快取指定工作區的 .harniignore 與 .gitignore 規則（依 mtime 自動失效重讀） */
  public async loadWorkspaceRules(workspaceRoot: string): Promise<void> {
    const resolvedRoot = path.resolve(workspaceRoot);
    this.lastLoadedWorkspaceRoot = resolvedRoot;

    const existing = this.workspaceCache.get(resolvedRoot);
    const harniignorePath = path.join(resolvedRoot, '.harniignore');
    const gitignorePath = path.join(resolvedRoot, '.gitignore');

    const [harniResult, gitResult] = await Promise.all([
      readIgnoreFileIfChanged(
        harniignorePath,
        existing?.harniignoreMtimeMs,
        existing?.harniignoreRules,
      ),
      readIgnoreFileIfChanged(
        gitignorePath,
        existing?.gitignoreMtimeMs,
        existing?.gitignoreRules,
      ),
    ]);

    if (this.workspaceCache.has(resolvedRoot)) {
      this.workspaceCache.delete(resolvedRoot);
    }
    this.workspaceCache.set(resolvedRoot, {
      harniignoreMtimeMs: harniResult.mtimeMs,
      harniignoreRules: harniResult.rules,
      gitignoreMtimeMs: gitResult.mtimeMs,
      gitignoreRules: gitResult.rules,
    });
    while (this.workspaceCache.size > MAX_WORKSPACE_CACHE_ENTRIES) {
      const oldestKey = this.workspaceCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.workspaceCache.delete(oldestKey);
    }
  }

  public getWorkspaceCacheSize(): number {
    return this.workspaceCache.size;
  }

  /** 檢查指定路徑（絕對或相對路徑）在給定模式下是否應被阻擋 */
  public async checkPath(
    targetPath: string,
    workspaceRoot: string,
    mode: SecretCheckMode,
    isDirectory?: boolean,
  ): Promise<SecretCheckResult> {
    if (!this.enabled) {
      return { blocked: false };
    }

    const resolvedRoot = path.resolve(workspaceRoot);
    await this.loadWorkspaceRules(resolvedRoot);

    const resolvedTarget = path.isAbsolute(targetPath)
      ? path.resolve(targetPath)
      : path.resolve(resolvedRoot, targetPath);

    let resolvedIsDir = isDirectory;
    try {
      const lstat = await fs.lstat(resolvedTarget);
      if (resolvedIsDir === undefined) {
        if (lstat.isSymbolicLink()) {
          const stat = await fs.stat(resolvedTarget);
          resolvedIsDir = stat.isDirectory();
        } else {
          resolvedIsDir = lstat.isDirectory();
        }
      }
    } catch {
      resolvedIsDir = resolvedIsDir ?? false;
    }

    const rawRel = path.relative(resolvedRoot, resolvedTarget);
    const normalizedRel = isRelativeOutside(rawRel)
      ? normalizeRelativePath(path.basename(resolvedTarget))
      : normalizeRelativePath(rawRel);

    const primaryResult = this.checkPathSync(
      normalizedRel,
      mode,
      resolvedIsDir,
      resolvedRoot,
    );
    if (primaryResult.blocked) {
      return primaryResult;
    }

    // Defense-in-depth: always check resolved real path (covers ancestor symlinks and dangling symlinks)
    const realInfo = resolveRealTargetPathSync(resolvedTarget, resolvedRoot);
    if (realInfo?.symlinkLoop) {
      return {
        blocked: true,
        reason: 'custom-deny',
        message: `Access denied by SecretGuard (symlink loop): '${normalizedRel || targetPath}' resolves through a symlink loop.`,
      };
    }

    if (realInfo && realInfo.realTarget) {
      const realRel = realInfo.isOutsideWorkspace
        ? normalizeRelativePath(path.basename(realInfo.realTarget))
        : normalizeRelativePath(realInfo.relativePosix);

      let realIsDir = resolvedIsDir ?? false;
      if (!realIsDir) {
        try {
          const realStat = await fs.stat(realInfo.realTarget);
          realIsDir = realStat.isDirectory();
        } catch {
          // Target may not exist yet (dangling symlink)
        }
      }

      if (realRel && realRel !== normalizedRel) {
        const realResult = this.checkPathSync(
          realRel,
          mode,
          realIsDir,
          resolvedRoot,
        );
        if (realResult.blocked) {
          return realResult;
        }
      }
    }

    return { blocked: false };
  }

  /** 同步版本（使用已快取之規則，供遍歷目錄高效呼叫） */
  public checkPathSync(
    relativePath: string,
    mode: SecretCheckMode,
    isDirectory = false,
    workspaceRoot?: string,
  ): SecretCheckResult {
    if (!this.enabled) {
      return { blocked: false };
    }

    const normalizedRel = normalizeRelativePath(relativePath);
    if (!normalizedRel) {
      return { blocked: false };
    }

    // 2. extraAllowPatterns 放行
    for (const allowRule of this.extraAllowRules) {
      if (ruleMatchesPath(allowRule, normalizedRel, isDirectory)) {
        return { blocked: false };
      }
    }

    const cacheKey = workspaceRoot
      ? path.resolve(workspaceRoot)
      : this.lastLoadedWorkspaceRoot;
    const cached = cacheKey ? this.workspaceCache.get(cacheKey) : undefined;

    // Strict Agent Path Guard mode: built-in secret protection and extraDenyRules
    // strictly take precedence over .harniignore negation (!pattern) overrides.
    if (!this.allowIgnoreNegationOverride) {
      for (const denyRule of this.extraDenyRules) {
        if (ruleMatchesPath(denyRule, normalizedRel, isDirectory)) {
          return {
            blocked: true,
            reason: 'custom-deny',
            matchedPattern: denyRule.raw,
            message: `Access denied by SecretGuard (custom rule): '${normalizedRel}' matched protected pattern '${denyRule.raw}'.`,
          };
        }
      }
      if (this.blockDefaultSecrets) {
        const matchedSecret = matchDefaultSecretPattern(normalizedRel, isDirectory);
        if (matchedSecret) {
          return {
            blocked: true,
            reason: 'default-secret',
            matchedPattern: matchedSecret,
            message: `Access denied by SecretGuard (secret file protection): '${normalizedRel}' matched protected pattern '${matchedSecret}'. Sensitive files cannot be read or modified by tools.`,
          };
        }
      }
    }

    // 3. .harniignore 規則依順序評估（支援 !pattern 否定放行，可於一般模式下覆寫預設敏感檔案阻擋）
    if (this.respectHarniignore && cached && cached.harniignoreRules.length > 0) {
      const harniDecision = evaluateIgnoreRules(
        cached.harniignoreRules,
        normalizedRel,
        isDirectory,
      );
      if (harniDecision) {
        if (harniDecision.blocked) {
          return {
            blocked: true,
            reason: 'harniignore',
            matchedPattern: harniDecision.matchedPattern,
            message: `Access denied by SecretGuard (.harniignore): '${normalizedRel}' matched protected pattern '${harniDecision.matchedPattern}'.`,
          };
        }
        // Explicitly negated by !pattern in .harniignore -> override default secrets
        return { blocked: false };
      }
    }

    // 4. extraDenyPatterns 阻擋
    for (const denyRule of this.extraDenyRules) {
      if (ruleMatchesPath(denyRule, normalizedRel, isDirectory)) {
        return {
          blocked: true,
          reason: 'custom-deny',
          matchedPattern: denyRule.raw,
          message: `Access denied by SecretGuard (custom rule): '${normalizedRel}' matched protected pattern '${denyRule.raw}'.`,
        };
      }
    }

    // 5. 預設敏感檔案規則（先檢查範本放行，再檢查預設阻擋清單）
    if (this.blockDefaultSecrets) {
      const matchedSecret = matchDefaultSecretPattern(normalizedRel, isDirectory);
      if (matchedSecret) {
        return {
          blocked: true,
          reason: 'default-secret',
          matchedPattern: matchedSecret,
          message: `Access denied by SecretGuard (secret file protection): '${normalizedRel}' matched protected pattern '${matchedSecret}'. Sensitive files cannot be read or modified by tools.`,
        };
      }
    }

    // 6. .gitignore 規則
    const shouldCheckGitignore =
      mode === 'discover'
        ? this.respectGitignoreOnDiscovery
        : this.blockGitignoredOnDirectAccess;

    if (shouldCheckGitignore && cached && cached.gitignoreRules.length > 0) {
      const gitDecision = evaluateIgnoreRules(
        cached.gitignoreRules,
        normalizedRel,
        isDirectory,
      );
      if (gitDecision?.blocked) {
        return {
          blocked: true,
          reason: 'gitignore',
          matchedPattern: gitDecision.matchedPattern,
          message: `Access denied by SecretGuard (.gitignore): '${normalizedRel}' matched ignored pattern '${gitDecision.matchedPattern}'.`,
        };
      }
    }

    return { blocked: false };
  }
}

/** 預設全域實例（工具於 context.secretGuard 未指定時使用） */
export const defaultSecretGuard = new SecretGuard();

const PLACEHOLDER_EXACT_VALUES = new Set([
  'example',
  'changeme',
  'change_me',
  'change-me',
  'placeholder',
  'redacted',
  'dummy',
  'test',
  'testing',
  'undefined',
  'null',
  'none',
  'empty',
  'secret',
  'password',
  'api_key',
  'apikey',
]);

const PLACEHOLDER_PREFIXES = [
  'your_',
  'your-',
  'example_',
  'example-',
  'placeholder',
  'changeme',
  'change_me',
  'change-me',
  'dummy_',
  'dummy-',
  'fake_',
  'fake-',
  'sample_',
  'sample-',
  'insert_',
  'replace_',
  'enter_',
  'put_your',
  'test_key',
  'test_secret',
  'test_token',
  'test_pass',
  'test-key',
  'test-secret',
  'test-token',
  'test-pass',
  'process.env.',
  'import.meta.',
  'env.',
];

function isPlaceholderOrCodeValue(rawValue: string): boolean {
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed.length < 8) {
    return true;
  }
  if (trimmed.includes('[REDACTED:')) {
    return true;
  }
  if (
    (trimmed.startsWith('<') && trimmed.endsWith('>')) ||
    (trimmed.startsWith('${') && trimmed.endsWith('}')) ||
    trimmed.startsWith('$')
  ) {
    return true;
  }
  // All repeated masking chars like ********, xxxxxxxx, --------
  if (/^[*xX.\-_]+$/.test(trimmed)) {
    return true;
  }
  // Looks like a function call or JS/TS property expression rather than a literal credential
  if (/^[a-zA-Z_$][\w$.]*\([^)]*\)[;,]?$/.test(trimmed)) {
    return true;
  }

  const lower = trimmed.toLowerCase();
  if (PLACEHOLDER_EXACT_VALUES.has(lower)) {
    return true;
  }
  if (PLACEHOLDER_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return true;
  }
  if (
    lower.includes('your_key') ||
    lower.includes('your_api_key') ||
    lower.includes('your_token') ||
    lower.includes('your_secret') ||
    lower.includes('placeholder') ||
    lower.includes('changeme') ||
    lower === 'redacted' ||
    lower.startsWith('redacted_') ||
    lower.startsWith('redacted-') ||
    /^test[-_]?(?:value|123.*)?$/i.test(trimmed) ||
    lower.includes('example') ||
    lower.includes('dummy')
  ) {
    return true;
  }

  return false;
}

function isPemLabelChar(code: number): boolean {
  return (
    (code >= 65 && code <= 90) || // A-Z
    (code >= 48 && code <= 57) || // 0-9
    code === 32 // space
  );
}

function findNextPemMarker(
  input: string,
  prefix: '-----BEGIN ' | '-----END ',
  fromIndex: number,
): { start: number; end: number } | null {
  let pos = fromIndex;
  while (pos < input.length) {
    const markerIdx = input.indexOf(prefix, pos);
    if (markerIdx === -1) return null;
    const labelStart = markerIdx + prefix.length;
    let scan = labelStart;
    while (scan < input.length && isPemLabelChar(input.charCodeAt(scan))) {
      scan += 1;
    }
    if (
      input.startsWith('-----', scan) &&
      scan - labelStart >= 11 &&
      input.slice(scan - 11, scan) === 'PRIVATE KEY'
    ) {
      return { start: markerIdx, end: scan + 5 };
    }
    pos = Math.max(labelStart, scan);
  }
  return null;
}

/**
 * Linear-time O(n) scanner that replaces PEM private key blocks without
 * polynomial regex backtracking on repeated BEGIN markers.
 */
export function redactPemPrivateKeyBlocks(
  input: string,
  replacer: (block: string) => string,
): string {
  if (!input || !input.includes('PRIVATE KEY-----')) {
    return input;
  }

  let result = '';
  let cursor = 0;

  while (cursor < input.length) {
    const begin = findNextPemMarker(input, '-----BEGIN ', cursor);
    if (!begin) {
      result += input.slice(cursor);
      return result;
    }
    const end = findNextPemMarker(input, '-----END ', begin.end);
    if (!end) {
      result += input.slice(cursor);
      return result;
    }
    result += input.slice(cursor, begin.start);
    result += replacer(input.slice(begin.start, end.end));
    cursor = end.end;
  }

  return result;
}

/** 對文字輸出進行高風險憑證脫敏 */
export function redactSecrets(input: string): RedactSecretsResult {
  if (!input) {
    return { text: input, redactionCount: 0, matchedTypes: [] };
  }

  let output = input;
  let redactionCount = 0;
  const matchedTypes = new Set<string>();

  const recordHit = (type: string) => {
    redactionCount += 1;
    matchedTypes.add(type);
  };

  // 1. PEM Private Key Block (multiline, linear-time scanner)
  output = redactPemPrivateKeyBlocks(output, (match) => {
    if (match.includes('[REDACTED:')) return match;
    recordHit('private-key');
    return '[REDACTED:private-key]';
  });

  // 2. Database connection strings with embedded password
  output = output.replace(
    /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql):\/\/[^:\s'"`]*:)([^@\s'"`]+)(@[^\s'"`]+)/gi,
    (match, prefix: string, password: string, suffix: string) => {
      if (
        password.includes('[REDACTED:') ||
        (password.startsWith('<') && password.endsWith('>')) ||
        /^[*xX]+$/.test(password)
      ) {
        return match;
      }
      recordHit('db-url');
      return `${prefix}[REDACTED:db-url]${suffix}`;
    },
  );

  // 3. Anthropic API Keys
  output = output.replace(/\bsk-ant-[A-Za-z0-9_-]{16,}\b/g, () => {
    recordHit('anthropic-key');
    return '[REDACTED:anthropic-key]';
  });

  // 4. OpenAI API Keys (sk-..., sk-proj-..., sk-svcacct-..., sk-admin-...)
  output = output.replace(
    /\bsk-(?!ant-)(?:(?:proj|svcacct|admin|None)-)?[A-Za-z0-9_-]{18,}\b/g,
    () => {
      recordHit('openai-key');
      return '[REDACTED:openai-key]';
    },
  );

  // 5. Google API Keys
  output = output.replace(/\bAIza[0-9A-Za-z_-]{35}\b/g, () => {
    recordHit('google-api-key');
    return '[REDACTED:google-api-key]';
  });

  // 6. GitHub Tokens
  output = output.replace(
    /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,})\b/g,
    () => {
      recordHit('github-token');
      return '[REDACTED:github-token]';
    },
  );

  // 7. AWS Access Key IDs
  output = output.replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, () => {
    recordHit('aws-access-key');
    return '[REDACTED:aws-access-key]';
  });

  // 8. Slack Tokens
  output = output.replace(/\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g, () => {
    recordHit('slack-token');
    return '[REDACTED:slack-token]';
  });

  // 9. Stripe Live Keys
  output = output.replace(/\b(?:sk|rk)_live_[0-9A-Za-z]{16,}\b/g, () => {
    recordHit('stripe-key');
    return '[REDACTED:stripe-key]';
  });

  // 10. npm Tokens
  output = output.replace(/\bnpm_[A-Za-z0-9]{20,}\b/g, () => {
    recordHit('npm-token');
    return '[REDACTED:npm-token]';
  });

  // 11. PyPI Tokens
  output = output.replace(/\bpypi-[A-Za-z0-9_-]{20,}\b/g, () => {
    recordHit('pypi-token');
    return '[REDACTED:pypi-token]';
  });

  // 12. Authorization Bearer Tokens (length >= 20; skips already-redacted [REDACTED:...])
  output = output.replace(
    /(\bBearer\s+)([A-Za-z0-9._~+/=-]{20,})/gi,
    (_match, prefix: string) => {
      recordHit('bearer-token');
      return `${prefix}[REDACTED:bearer-token]`;
    },
  );

  // 13. Sensitive environment variable assignments (KEY=VALUE)
  output = output.replace(
    /(^|[^\w])((?:[A-Z][A-Z0-9_]*_(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|AUTH_TOKEN|REFRESH_TOKEN|PRIVATE_KEY|SECRET|PASSWORD|PASSWD|TOKEN|APIKEY))|(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|AUTH_TOKEN|REFRESH_TOKEN|PRIVATE_KEY|PASSWORD|PASSWD|SECRET))(\s*=\s*)(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"'`\r\n#]+))/g,
    (
      match,
      leading: string,
      key: string,
      eq: string,
      doubleQuoted: string | undefined,
      singleQuoted: string | undefined,
      unquoted: string | undefined,
    ) => {
      const value = doubleQuoted ?? singleQuoted ?? unquoted ?? '';
      if (isPlaceholderOrCodeValue(value)) {
        return match;
      }
      recordHit('env-secret');
      if (doubleQuoted !== undefined) {
        return `${leading}${key}${eq}"[REDACTED:env-secret]"`;
      }
      if (singleQuoted !== undefined) {
        return `${leading}${key}${eq}'[REDACTED:env-secret]'`;
      }
      return `${leading}${key}${eq}[REDACTED:env-secret]`;
    },
  );

  return {
    text: output,
    redactionCount,
    matchedTypes: Array.from(matchedTypes),
  };
}
