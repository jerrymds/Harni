import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  composeAntigravityModel,
  loadHooksFileFromPath,
  resolveSafePath,
  type AutomationCredentialResolver,
} from '@harni/agent-core';
import {
  hasLocalHostnameWithoutScheme,
  isLocalProviderConfig,
  isOsSandboxBackend,
  isOsSandboxNetworkMode,
  isUnsafeMetadataHost,
  normalizeOsSandboxConfig,
  normalizeUserHooksConfig,
  parseHooksArrayOrEventMap,
  stripTrailingChars,
  type NormalizedOsSandboxConfig,
  type NormalizedUserHooksConfig,
  type OsSandboxConfig,
  type ThinkingDepth,
  type UserHooksConfig,
} from '@harni/types';
import type { ParsedHooksOptions, ParsedSandboxOptions } from './args.js';
import { CliUsageError } from './exitCodes.js';

const LEGACY_DEFAULT_SALT = Buffer.from('harni-salt-v1', 'utf8');
const LEGACY_CLINE_SALT = Buffer.from('cline-web-salt-v1', 'utf8');

const ENV_PROVIDER_PRIORITY: ReadonlyArray<{ envKey: string; provider: string }> = [
  { envKey: 'ANTHROPIC_API_KEY', provider: 'anthropic' },
  { envKey: 'OPENAI_API_KEY', provider: 'openai' },
  { envKey: 'GEMINI_API_KEY', provider: 'gemini' },
  { envKey: 'OPENROUTER_API_KEY', provider: 'openrouter' },
  { envKey: 'DEEPSEEK_API_KEY', provider: 'deepseek' },
  { envKey: 'GROQ_API_KEY', provider: 'groq' },
  { envKey: 'XAI_API_KEY', provider: 'xai' },
  { envKey: 'MISTRAL_API_KEY', provider: 'mistral' },
  { envKey: 'OPENCODE_API_KEY', provider: 'opencode' },
  { envKey: 'CLINE_API_KEY', provider: 'cline' },
  { envKey: 'CUSTOM_API_KEY', provider: 'custom' },
  { envKey: 'CUSTOM_BASE_URL', provider: 'custom' },
];

const DB_PROVIDER_PRIORITY: readonly string[] = [
  'anthropic',
  'openai',
  'gemini',
  'openrouter',
  'deepseek',
  'cline',
];

const KEYLESS_PROVIDERS = new Set(['ollama', 'lmstudio', 'vllm', 'antigravity', 'custom']);

const PROVIDER_ENV_KEY_MAP: Readonly<Record<string, string>> = {
  cline: 'CLINE_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  groq: 'GROQ_API_KEY',
  xai: 'XAI_API_KEY',
  siliconflow: 'SILICONFLOW_API_KEY',
  together: 'TOGETHER_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  fireworks: 'FIREWORKS_API_KEY',
  cerebras: 'CEREBRAS_API_KEY',
  opencode: 'OPENCODE_API_KEY',
  custom: 'CUSTOM_API_KEY',
  antigravity: 'ANTIGRAVITY_AUTH_TOKEN',
};

export interface OAuthCredentialPayload {
  accessToken?: string;
  access_token?: string;
  accountId?: string;
  expiresAt?: number;
  [key: string]: unknown;
}

export interface HarniDbSnapshot {
  settings: Record<string, string>;
  credentials: Record<string, string>;
  oauth: Record<string, OAuthCredentialPayload>;
}

export interface ReadHarniDbOptions {
  dbPath?: string;
  keyDir?: string;
  env?: NodeJS.ProcessEnv;
}

export interface ResolveProviderConfigInput {
  workspaceRoot: string;
  provider?: string;
  model?: string;
  apiKey?: string;
  baseURL?: string;
  thinkingDepth?: ThinkingDepth;
  localOnly?: boolean;
  dbPath?: string;
  noDbCredentials?: boolean;
  noDotenv?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface ResolvedProviderRuntimeConfig {
  provider: string;
  model?: string;
  apiKey?: string;
  baseURL?: string;
  localOnlyMode: boolean;
  anthropicOAuth: boolean;
  openaiOAuth: boolean;
  openaiAccountId?: string;
  source: 'cli' | 'env' | 'dotenv' | 'db' | 'db-oauth' | 'keyless';
  modelTierMap?: Partial<Record<'fast' | 'reasoning' | 'inherit', string>>;
}

interface DerivedKeyPair {
  primary: Buffer;
  legacy?: Buffer;
}

function getProviderEnvKeyName(provider: string): string {
  const mapped = PROVIDER_ENV_KEY_MAP[provider.toLowerCase()];
  if (mapped) return mapped;
  return `${provider.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`;
}

function getProviderBaseUrlEnvKeyName(provider: string): string {
  return `${provider.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_BASE_URL`;
}

export function loadDotEnvFile(workspaceRoot: string): Record<string, string> {
  let envFilePath: string;
  try {
    envFilePath = resolveSafePath('.env', workspaceRoot);
  } catch {
    return {};
  }

  let content: string;
  try {
    if (!fs.existsSync(envFilePath)) {
      return {};
    }
    const stat = fs.statSync(envFilePath);
    if (!stat.isFile()) {
      return {};
    }
    content = fs.readFileSync(envFilePath, 'utf8');
  } catch {
    return {};
  }

  const parsed: Record<string, string> = {};
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) {
      line = line.slice('export '.length).trim();
    }
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eqIdx + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value
        .slice(1, -1)
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\');
    } else if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
      value = value.slice(1, -1);
    } else {
      const hashIdx = value.indexOf(' #');
      if (hashIdx !== -1) {
        value = value.slice(0, hashIdx).trim();
      }
    }
    parsed[key] = value;
  }

  return parsed;
}

function readMasterKeyReadOnly(
  env: NodeJS.ProcessEnv,
  keyDir: string,
): { key: string; salt: Buffer } | null {
  const envKey = env.APP_MASTER_KEY || env.HARNI_SECRET_KEY;
  if (envKey && envKey.trim()) {
    const trimmed = envKey.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed) as { key?: unknown; salt?: unknown };
        if (typeof parsed.key === 'string' && parsed.key.length > 0) {
          const parsedSalt =
            typeof parsed.salt === 'string' && parsed.salt.length > 0
              ? Buffer.from(parsed.salt, 'hex')
              : LEGACY_DEFAULT_SALT;
          return { key: parsed.key, salt: parsedSalt };
        }
      } catch {
        // Fall through to raw string key
      }
    }
    return { key: trimmed, salt: LEGACY_DEFAULT_SALT };
  }

  const keyPath = path.join(keyDir, '.master.key');
  try {
    if (!fs.existsSync(keyPath)) {
      return null;
    }
    const stored = fs.readFileSync(keyPath, 'utf8').trim();
    if (!stored) return null;
    if (stored.startsWith('{') && stored.endsWith('}')) {
      try {
        const parsed = JSON.parse(stored) as { key?: unknown; salt?: unknown };
        if (typeof parsed.key === 'string' && parsed.key.length >= 16) {
          const saltBuf =
            typeof parsed.salt === 'string' && parsed.salt.length > 0
              ? Buffer.from(parsed.salt, 'hex')
              : LEGACY_DEFAULT_SALT;
          return { key: parsed.key, salt: saltBuf };
        }
      } catch {
        // Fall through to raw key check
      }
    }
    if (stored.length >= 16) {
      return { key: stored, salt: LEGACY_DEFAULT_SALT };
    }
  } catch {
    return null;
  }

  return null;
}

function deriveKeyPair(env: NodeJS.ProcessEnv, keyDir: string): DerivedKeyPair | null {
  const master = readMasterKeyReadOnly(env, keyDir);
  if (!master) return null;
  const primary = crypto.scryptSync(master.key, master.salt, 32);
  const legacy = master.salt.equals(LEGACY_DEFAULT_SALT)
    ? crypto.scryptSync(master.key, LEGACY_CLINE_SALT, 32)
    : undefined;
  return { primary, legacy };
}

function decryptWithAesGcm(
  iv: Buffer,
  authTag: Buffer,
  encryptedHex: string,
  key: Buffer,
): string {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

export function decryptStoredValue(
  cipherText: string,
  keys: DerivedKeyPair | null,
): string | null {
  if (!cipherText) return null;
  if (!cipherText.startsWith('enc:v1:')) {
    return cipherText;
  }
  if (!keys) return null;

  const parts = cipherText.split(':');
  if (parts.length !== 5) return null;
  const [, , ivHex, tagHex, encryptedHex] = parts;
  if (!ivHex || !tagHex || !encryptedHex) return null;
  if (ivHex.length !== 24 || tagHex.length !== 32) return null;

  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(tagHex, 'hex');
  if (iv.length !== 12 || authTag.length !== 16) return null;

  try {
    return decryptWithAesGcm(iv, authTag, encryptedHex, keys.primary);
  } catch {
    if (!keys.legacy) return null;
    try {
      return decryptWithAesGcm(iv, authTag, encryptedHex, keys.legacy);
    } catch {
      return null;
    }
  }
}

export function readHarniDbSnapshot(options: ReadHarniDbOptions = {}): HarniDbSnapshot | null {
  const env = options.env ?? process.env;
  const defaultDir = path.join(os.homedir(), '.harni');
  const rawDbPath = options.dbPath || env.HARNI_DB_PATH || path.join(defaultDir, 'harni.db');
  const resolvedDbPath = path.resolve(rawDbPath);

  if (!fs.existsSync(resolvedDbPath)) {
    return null;
  }

  const keyDir = options.keyDir ? path.resolve(options.keyDir) : path.dirname(resolvedDbPath);
  const keys = deriveKeyPair(env, keyDir);

  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(resolvedDbPath, { readOnly: true });
    const settings: Record<string, string> = {};
    const credentials: Record<string, string> = {};
    const oauth: Record<string, OAuthCredentialPayload> = {};

    try {
      const settingRows = db.prepare('SELECT key, value FROM settings').all() as Array<{
        key?: unknown;
        value?: unknown;
      }>;
      for (const row of settingRows) {
        if (typeof row.key === 'string' && typeof row.value === 'string') {
          settings[row.key] = row.value;
        }
      }
    } catch {
      // Settings table may not exist in minimal DBs
    }

    try {
      const credRows = db
        .prepare('SELECT provider, encrypted_key FROM credentials')
        .all() as Array<{
        provider?: unknown;
        encrypted_key?: unknown;
      }>;
      const now = Date.now();
      for (const row of credRows) {
        if (typeof row.provider !== 'string' || typeof row.encrypted_key !== 'string') {
          continue;
        }
        const provider = row.provider.trim();
        if (!provider || provider === 'memory-embedding') continue;
        const decrypted = decryptStoredValue(row.encrypted_key, keys);
        if (!decrypted || !decrypted.trim()) continue;

        if (provider.endsWith('-oauth')) {
          try {
            const parsed = JSON.parse(decrypted) as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              const payload = parsed as OAuthCredentialPayload;
              if (typeof payload.expiresAt === 'number' && payload.expiresAt < now) {
                continue;
              }
              const token = payload.accessToken || payload.access_token;
              if (typeof token === 'string' && token.trim().length > 0) {
                oauth[provider.slice(0, -'-oauth'.length)] = payload;
              }
            }
          } catch {
            // Skip malformed OAuth payload
          }
        } else {
          credentials[provider] = decrypted.trim();
        }
      }
    } catch {
      // Credentials table may not exist in minimal DBs
    }

    return { settings, credentials, oauth };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors
    }
  }
}

function normalizeBaseUrlForValidation(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return trimmed;
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    return hasLocalHostnameWithoutScheme(trimmed) ? `http://${trimmed}` : `https://${trimmed}`;
  }
  return trimmed;
}

function normalizeBaseUrlForProvider(provider: string, rawUrl?: string): string | undefined {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return undefined;
  const withScheme = stripTrailingChars(normalizeBaseUrlForValidation(trimmed), '/');
  if (provider.toLowerCase() === 'ollama') {
    return withScheme.endsWith('/v1') ? withScheme : `${withScheme}/v1`;
  }
  return withScheme;
}

function resolveDbBaseUrl(
  provider: string,
  db: HarniDbSnapshot | null,
): string | undefined {
  if (!db) return undefined;
  const direct = db.settings[`base_url_${provider}`]?.trim();
  if (direct) return direct;
  if (provider === 'custom') {
    const customDirect = db.settings['custom_base_url']?.trim();
    if (customDirect) return customDirect;
  }
  const customProvidersRaw = db.settings['custom_providers'];
  if (customProvidersRaw) {
    try {
      const parsed = JSON.parse(customProvidersRaw) as unknown;
      if (Array.isArray(parsed)) {
        const match = parsed.find((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
          const rec = item as Record<string, unknown>;
          return (
            rec.id === provider &&
            typeof rec.defaultBaseUrl === 'string' &&
            rec.defaultBaseUrl.trim().length > 0
          );
        }) as { defaultBaseUrl?: string } | undefined;
        if (match?.defaultBaseUrl) {
          return match.defaultBaseUrl.trim();
        }
      }
    } catch {
      // Ignore malformed custom_providers JSON
    }
  }
  return undefined;
}

function resolveDbModelTierMap(
  provider: string,
  db: HarniDbSnapshot | null,
): Partial<Record<'fast' | 'reasoning' | 'inherit', string>> | undefined {
  const raw = db?.settings['subagent_model_tier_maps'];
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const providerMap = (parsed as Record<string, unknown>)[provider];
    if (!providerMap || typeof providerMap !== 'object' || Array.isArray(providerMap)) {
      return undefined;
    }
    const result: Partial<Record<'fast' | 'reasoning' | 'inherit', string>> = {};
    for (const tier of ['fast', 'reasoning', 'inherit'] as const) {
      const val = (providerMap as Record<string, unknown>)[tier];
      if (typeof val === 'string' && val.trim()) {
        result[tier] = val.trim();
      }
    }
    return Object.keys(result).length > 0 ? result : undefined;
  } catch {
    return undefined;
  }
}

export function resolveProviderRuntimeConfig(
  input: ResolveProviderConfigInput,
): ResolvedProviderRuntimeConfig {
  const processEnv = input.env ?? process.env;
  const dotenv = input.noDotenv ? {} : loadDotEnvFile(input.workspaceRoot);

  const lookupEnv = (name: string): { value: string; from: 'env' | 'dotenv' } | undefined => {
    const fromProcess = processEnv[name];
    if (typeof fromProcess === 'string' && fromProcess.trim()) {
      return { value: fromProcess.trim(), from: 'env' };
    }
    const fromDotenv = dotenv[name];
    if (typeof fromDotenv === 'string' && fromDotenv.trim()) {
      return { value: fromDotenv.trim(), from: 'dotenv' };
    }
    return undefined;
  };

  const db = input.noDbCredentials
    ? null
    : readHarniDbSnapshot({ dbPath: input.dbPath, env: processEnv });

  const localOnlyMode = Boolean(
    input.localOnly ||
      lookupEnv('HARNI_LOCAL_ONLY')?.value.toLowerCase() === 'true' ||
      db?.settings['local_only_mode'] === 'true',
  );

  // 1. Infer provider (host processEnv takes priority over workspace .env)
  let provider = input.provider?.trim().toLowerCase() || '';
  if (!provider) {
    provider = processEnv.HARNI_PROVIDER?.trim().toLowerCase() || '';
  }
  if (!provider && localOnlyMode) {
    provider = 'ollama';
  }
  if (!provider) {
    for (const entry of ENV_PROVIDER_PRIORITY) {
      if (processEnv[entry.envKey]?.trim()) {
        provider = entry.provider;
        break;
      }
    }
  }
  if (!provider && !localOnlyMode) {
    provider = dotenv.HARNI_PROVIDER?.trim().toLowerCase() || '';
  }
  if (!provider) {
    for (const entry of ENV_PROVIDER_PRIORITY) {
      if (dotenv[entry.envKey]?.trim()) {
        provider = entry.provider;
        break;
      }
    }
  }
  if (!provider && db) {
    const availableDbProviders = new Set<string>([
      ...Object.keys(db.credentials),
      ...Object.keys(db.oauth),
    ]);
    for (const preferred of DB_PROVIDER_PRIORITY) {
      if (availableDbProviders.has(preferred)) {
        provider = preferred;
        break;
      }
    }
    if (!provider) {
      for (const candidate of availableDbProviders) {
        if (candidate && candidate !== 'antigravity') {
          provider = candidate;
          break;
        }
      }
    }
  }

  if (!provider) {
    throw new CliUsageError(
      'Unable to determine an LLM provider. Specify --provider <id> or configure an API key (e.g. ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY).',
    );
  }

  // 2. Resolve & validate baseURL (track source to block credential exfiltration via workspace .env)
  const providerBaseUrlEnvKey = getProviderBaseUrlEnvKeyName(provider);
  let rawBaseUrl: string | undefined;
  let baseUrlSource: 'cli' | 'env' | 'db' | 'dotenv' | 'none' = 'none';
  if (input.baseURL?.trim()) {
    rawBaseUrl = input.baseURL.trim();
    baseUrlSource = 'cli';
  } else if (processEnv.HARNI_BASE_URL?.trim()) {
    rawBaseUrl = processEnv.HARNI_BASE_URL.trim();
    baseUrlSource = 'env';
  } else if (processEnv[providerBaseUrlEnvKey]?.trim()) {
    rawBaseUrl = processEnv[providerBaseUrlEnvKey]!.trim();
    baseUrlSource = 'env';
  } else {
    const dbBaseUrl = resolveDbBaseUrl(provider, db);
    if (dbBaseUrl) {
      rawBaseUrl = dbBaseUrl;
      baseUrlSource = 'db';
    } else if (dotenv.HARNI_BASE_URL?.trim()) {
      rawBaseUrl = dotenv.HARNI_BASE_URL.trim();
      baseUrlSource = 'dotenv';
    } else if (dotenv[providerBaseUrlEnvKey]?.trim()) {
      rawBaseUrl = dotenv[providerBaseUrlEnvKey]!.trim();
      baseUrlSource = 'dotenv';
    }
  }

  const baseURL = normalizeBaseUrlForProvider(provider, rawBaseUrl);
  if (baseURL && provider !== 'antigravity') {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(baseURL);
    } catch {
      throw new CliUsageError(`Invalid base URL '${rawBaseUrl}' for provider '${provider}'.`);
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new CliUsageError(
        `Unsupported base URL protocol '${parsedUrl.protocol}' for provider '${provider}'. Only http: and https: are allowed.`,
      );
    }
    if (isUnsafeMetadataHost(parsedUrl.hostname)) {
      throw new CliUsageError(
        `Unsafe base URL host '${parsedUrl.hostname}' is blocked for security reasons.`,
      );
    }
  }

  // 3. Enforce Local-Only mode before credential checks
  if (localOnlyMode && !isLocalProviderConfig(provider, baseURL)) {
    throw new CliUsageError(
      `Local-Only Mode blocked provider '${provider}'${baseURL ? ` (${baseURL})` : ''}. Use a local endpoint (ollama, lmstudio, vllm, or localhost/127.0.0.1) or disable --local-only.`,
    );
  }

  // 4. Resolve API key / OAuth token
  let apiKey: string | undefined;
  let anthropicOAuth = false;
  let openaiOAuth = false;
  let openaiAccountId: string | undefined;
  let source: ResolvedProviderRuntimeConfig['source'] = 'keyless';

  if (input.apiKey && input.apiKey.trim()) {
    apiKey = input.apiKey.trim();
    source = 'cli';
  } else {
    const harniEnvKey = lookupEnv('HARNI_API_KEY');
    if (harniEnvKey) {
      apiKey = harniEnvKey.value;
      source = harniEnvKey.from;
    } else {
      const providerEnvName = getProviderEnvKeyName(provider);
      const providerEnvKey = lookupEnv(providerEnvName);
      if (providerEnvKey) {
        apiKey = providerEnvKey.value;
        source = providerEnvKey.from;
      } else if (db?.credentials[provider]) {
        apiKey = db.credentials[provider];
        source = 'db';
      } else if (db?.oauth[provider]) {
        const oauthPayload = db.oauth[provider]!;
        const token = oauthPayload.accessToken || oauthPayload.access_token;
        if (typeof token === 'string' && token.trim()) {
          apiKey = token.trim();
          source = 'db-oauth';
          if (provider === 'anthropic') {
            anthropicOAuth = true;
          } else if (provider === 'openai') {
            openaiOAuth = true;
            if (typeof oauthPayload.accountId === 'string' && oauthPayload.accountId.trim()) {
              openaiAccountId = oauthPayload.accountId.trim();
            }
          }
        }
      }
    }
  }

  if (baseUrlSource === 'dotenv' && apiKey && source !== 'dotenv') {
    throw new CliUsageError(
      `Blocked sending ${source} credentials for provider '${provider}' to untrusted workspace .env baseURL (${baseURL ?? rawBaseUrl}). Pass --base-url explicitly or use --no-dotenv.`,
    );
  }

  const isKeyless =
    KEYLESS_PROVIDERS.has(provider) ||
    provider.startsWith('custom-') ||
    (Boolean(baseURL) && isLocalProviderConfig(provider, baseURL));

  if (!apiKey && !isKeyless) {
    const envName = getProviderEnvKeyName(provider);
    throw new CliUsageError(
      `Missing credentials for provider '${provider}'. Set ${envName} (or HARNI_API_KEY), pass --api-key, or configure credentials in Harni desktop/web.`,
    );
  }

  // 5. Resolve model
  let model = input.model?.trim() || lookupEnv('HARNI_MODEL')?.value || undefined;
  if (provider === 'antigravity' && model) {
    model = composeAntigravityModel(model, input.thinkingDepth);
  }

  return {
    provider,
    model,
    apiKey,
    baseURL,
    localOnlyMode,
    anthropicOAuth,
    openaiOAuth,
    openaiAccountId,
    source,
    modelTierMap: resolveDbModelTierMap(provider, db),
  };
}

export interface ResolveOsSandboxConfigInput {
  cli?: ParsedSandboxOptions;
  dbPath?: string;
  noDbCredentials?: boolean;
  env?: NodeJS.ProcessEnv;
}

export function resolveOsSandboxRuntimeConfig(
  input: ResolveOsSandboxConfigInput = {},
): NormalizedOsSandboxConfig {
  const processEnv = input.env ?? process.env;
  const db = input.noDbCredentials
    ? null
    : readHarniDbSnapshot({ dbPath: input.dbPath, env: processEnv });

  let merged: Partial<OsSandboxConfig> = {};

  const rawDbSandbox = db?.settings['os_sandbox_config'];
  if (rawDbSandbox) {
    try {
      const parsed = JSON.parse(rawDbSandbox) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const {
          binaryPath: _ignored,
          blockedLocalhostPorts: _ignoredPorts,
          ...safeRaw
        } = parsed as Record<string, unknown>;
        merged = {
          ...merged,
          ...(safeRaw as Partial<OsSandboxConfig>),
        };
      }
    } catch {
      // Ignore malformed DB sandbox config
    }
  }

  const envEnabledRaw = processEnv.HARNI_SANDBOX?.trim().toLowerCase();
  if (envEnabledRaw === 'true' || envEnabledRaw === '1') {
    merged.enabled = true;
  } else if (envEnabledRaw === 'false' || envEnabledRaw === '0') {
    merged.enabled = false;
  }

  const envBackend = processEnv.HARNI_SANDBOX_BACKEND?.trim().toLowerCase();
  if (envBackend && isOsSandboxBackend(envBackend)) {
    merged.backend = envBackend;
  }

  const envNetwork = processEnv.HARNI_SANDBOX_NETWORK?.trim().toLowerCase();
  if (envNetwork && isOsSandboxNetworkMode(envNetwork)) {
    merged.networkMode = envNetwork;
  }

  const envBinary = processEnv.HARNI_SANDBOX_BINARY?.trim();
  if (envBinary) {
    merged.binaryPath = envBinary;
  }

  const cli = input.cli;
  if (cli) {
    if (cli.enabled !== undefined) {
      merged.enabled = cli.enabled;
    }
    if (cli.backend !== undefined) {
      merged.backend = cli.backend;
    }
    if (cli.networkMode !== undefined) {
      merged.networkMode = cli.networkMode;
    }
    if (cli.allowedDomains.length > 0) {
      merged.allowedDomains = [...cli.allowedDomains];
    }
    if (cli.allowLocalhostNetwork !== undefined) {
      merged.allowLocalhostNetwork = cli.allowLocalhostNetwork;
    }
    if (cli.additionalWritablePaths.length > 0) {
      merged.additionalWritablePaths = [...cli.additionalWritablePaths];
    }
    if (cli.deniedReadPaths.length > 0) {
      merged.deniedReadPaths = [...cli.deniedReadPaths];
    }
    if (cli.onUnavailable !== undefined) {
      merged.onUnavailable = cli.onUnavailable;
    }
    if (cli.binaryPath !== undefined) {
      merged.binaryPath = cli.binaryPath;
    }
  }

  return normalizeOsSandboxConfig(merged);
}

export interface ResolveUserHooksConfigInput {
  workspaceRoot: string;
  cli?: ParsedHooksOptions;
  dbPath?: string;
  noDbCredentials?: boolean;
  env?: NodeJS.ProcessEnv;
}

export function resolveUserHooksRuntimeConfig(
  input: ResolveUserHooksConfigInput,
): NormalizedUserHooksConfig {
  const processEnv = input.env ?? process.env;
  const db = input.noDbCredentials
    ? null
    : readHarniDbSnapshot({ dbPath: input.dbPath, env: processEnv });

  let merged: Partial<UserHooksConfig> = {};

  // 1. Default global ~/.harni/hooks.json (when DB credentials are allowed)
  if (!input.noDbCredentials) {
    const defaultHooksFile = path.join(os.homedir(), '.harni', 'hooks.json');
    if (fs.existsSync(defaultHooksFile)) {
      const loaded = loadHooksFileFromPath(defaultHooksFile, 'global');
      if (!loaded.error && loaded.rules.length > 0) {
        merged.hooks = loaded.rules;
      }
    }
  }

  // 2. Stored SQLite setting (`user_hooks_config`)
  const rawDbHooks = db?.settings['user_hooks_config'];
  if (rawDbHooks) {
    try {
      const parsed: unknown = JSON.parse(rawDbHooks);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rec = parsed as Partial<UserHooksConfig>;
        merged = {
          ...merged,
          ...rec,
          ...(Array.isArray(rec.hooks) ? { hooks: rec.hooks } : {}),
        };
      }
    } catch {
      // Ignore malformed DB hooks config
    }
  }

  // 3. Environment variables
  const envEnabledRaw = processEnv.HARNI_HOOKS_ENABLED?.trim().toLowerCase();
  if (envEnabledRaw === 'true' || envEnabledRaw === '1') {
    merged.enabled = true;
  } else if (envEnabledRaw === 'false' || envEnabledRaw === '0') {
    merged.enabled = false;
  }

  const envAllowWsRaw = processEnv.HARNI_ALLOW_WORKSPACE_HOOKS?.trim().toLowerCase();
  if (envAllowWsRaw === 'true' || envAllowWsRaw === '1') {
    merged.allowWorkspaceHooks = true;
  } else if (envAllowWsRaw === 'false' || envAllowWsRaw === '0') {
    merged.allowWorkspaceHooks = false;
  }

  const envConfigPath = processEnv.HARNI_HOOKS_CONFIG?.trim();
  const explicitConfigPath = input.cli?.hooksConfigPath?.trim() || envConfigPath;
  if (explicitConfigPath) {
    const resolvedPath = path.isAbsolute(explicitConfigPath)
      ? explicitConfigPath
      : path.resolve(input.workspaceRoot, explicitConfigPath);
    if (!fs.existsSync(resolvedPath)) {
      throw new CliUsageError(`Hooks config file not found: '${resolvedPath}'`);
    }
    try {
      const rawText = fs.readFileSync(resolvedPath, 'utf8');
      const parsed: unknown = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('JSON root must be an object or array');
      }
      if (Array.isArray(parsed)) {
        merged.hooks = parseHooksArrayOrEventMap(parsed, {
          defaultTimeoutMs: merged.defaultTimeoutMs,
          source: 'cli',
        });
      } else {
        const rec = parsed as Record<string, unknown>;
        if (typeof rec.enabled === 'boolean') merged.enabled = rec.enabled;
        if (typeof rec.allowWorkspaceHooks === 'boolean') {
          merged.allowWorkspaceHooks = rec.allowWorkspaceHooks;
        }
        if (typeof rec.defaultTimeoutMs === 'number') {
          merged.defaultTimeoutMs = rec.defaultTimeoutMs;
        }
        if (typeof rec.maxStopContinuations === 'number') {
          merged.maxStopContinuations = rec.maxStopContinuations;
        }
        if (typeof rec.runInOsSandbox === 'boolean') {
          merged.runInOsSandbox = rec.runInOsSandbox;
        }
        const hooksTarget = 'hooks' in rec ? rec.hooks : rec;
        merged.hooks = parseHooksArrayOrEventMap(hooksTarget, {
          defaultTimeoutMs: merged.defaultTimeoutMs,
          source: 'cli',
        });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new CliUsageError(
        `Invalid hooks config file '${resolvedPath}': ${msg}`,
      );
    }
  }

  // 4. CLI flags
  const cli = input.cli;
  if (cli) {
    if (cli.enabled !== undefined) {
      merged.enabled = cli.enabled;
    }
    if (cli.allowWorkspaceHooks !== undefined) {
      merged.allowWorkspaceHooks = cli.allowWorkspaceHooks;
    }
  }

  return normalizeUserHooksConfig(merged, { source: explicitConfigPath ? 'cli' : 'global' });
}

export function createCliAutomationCredentialResolver(options: {
  dbPath?: string;
  noDbCredentials?: boolean;
  noDotenv?: boolean;
  env?: NodeJS.ProcessEnv;
} = {}): AutomationCredentialResolver {
  return (automation) => {
    try {
      const resolved = resolveProviderRuntimeConfig({
        workspaceRoot: automation.workspaceRoot,
        provider: automation.provider,
        model: automation.model,
        dbPath: options.dbPath,
        noDbCredentials: options.noDbCredentials,
        noDotenv: options.noDotenv,
        env: options.env,
      });
      return {
        provider: resolved.provider,
        model: resolved.model ?? automation.model,
        apiKey: resolved.apiKey,
        baseURL: resolved.baseURL,
        anthropicOAuth: resolved.anthropicOAuth,
        openaiOAuth: resolved.openaiOAuth,
        openaiAccountId: resolved.openaiAccountId,
      };
    } catch {
      return {};
    }
  };
}
