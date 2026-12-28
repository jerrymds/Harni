import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CliUsageError,
  loadDotEnvFile,
  readHarniDbSnapshot,
  resolveProviderRuntimeConfig,
} from '../src/index.js';

function encryptWithScrypt(plainText: string, masterKey: string, salt: Buffer): string {
  const derived = crypto.scryptSync(masterKey, salt, 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', derived, iv);
  let encrypted = cipher.update(plainText, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
}

function createSyntheticDb(
  dbPath: string,
  settings: Record<string, string>,
  credentials: Record<string, string>,
): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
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
    `);
    const now = Date.now();
    const insertSetting = db.prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)',
    );
    for (const [k, v] of Object.entries(settings)) {
      insertSetting.run(k, v, now);
    }
    const insertCred = db.prepare(
      'INSERT INTO credentials (provider, encrypted_key, updated_at) VALUES (?, ?, ?)',
    );
    for (const [p, enc] of Object.entries(credentials)) {
      insertCred.run(p, enc, now);
    }
  } finally {
    db.close();
  }
}

describe('CLI Credentials & Config Resolution', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-cli-creds-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('loads workspace .env safely without mutating process.env', async () => {
    await fs.writeFile(
      path.join(tempDir, '.env'),
      [
        '# comment line',
        'OPENAI_API_KEY="sk-dotenv-openai"',
        "export GEMINI_API_KEY='gm-dotenv-key'",
        'CUSTOM_BASE_URL=http://localhost:8080/v1 # inline comment',
      ].join('\n'),
      'utf8',
    );
    const parsed = loadDotEnvFile(tempDir);
    expect(parsed.OPENAI_API_KEY).toBe('sk-dotenv-openai');
    expect(parsed.GEMINI_API_KEY).toBe('gm-dotenv-key');
    expect(parsed.CUSTOM_BASE_URL).toBe('http://localhost:8080/v1');
    expect(process.env.OPENAI_API_KEY).not.toBe('sk-dotenv-openai');
  });

  it('decrypts JSON-salt master key DB credentials read-only and follows priority', async () => {
    const masterKey = 'a'.repeat(64);
    const salt = crypto.randomBytes(16);
    await fs.writeFile(
      path.join(tempDir, '.master.key'),
      JSON.stringify({ version: 1, key: masterKey, salt: salt.toString('hex') }),
      'utf8',
    );
    const dbPath = path.join(tempDir, 'harni.db');
    createSyntheticDb(
      dbPath,
      {
        base_url_ollama: 'http://127.0.0.1:11434',
        base_url_openai: 'https://proxy.example.com/v1',
      },
      {
        anthropic: encryptWithScrypt('sk-db-anthropic', masterKey, salt),
        openai: encryptWithScrypt('sk-db-openai', masterKey, salt),
      },
    );

    await fs.writeFile(path.join(tempDir, '.env'), 'ANTHROPIC_API_KEY=sk-dotenv-anthropic\n', 'utf8');

    // DB fallback works when env is empty and noDotenv is true
    const fromDb = resolveProviderRuntimeConfig({
      workspaceRoot: tempDir,
      dbPath,
      noDotenv: true,
      env: {},
    });
    expect(fromDb.provider).toBe('anthropic');
    expect(fromDb.apiKey).toBe('sk-db-anthropic');
    expect(fromDb.source).toBe('db');

    // .env overrides DB
    const fromDotenv = resolveProviderRuntimeConfig({
      workspaceRoot: tempDir,
      provider: 'anthropic',
      dbPath,
      env: {},
    });
    expect(fromDotenv.apiKey).toBe('sk-dotenv-anthropic');
    expect(fromDotenv.source).toBe('dotenv');

    // provider env overrides .env
    const fromProviderEnv = resolveProviderRuntimeConfig({
      workspaceRoot: tempDir,
      provider: 'anthropic',
      dbPath,
      env: { ANTHROPIC_API_KEY: 'sk-env-anthropic' },
    });
    expect(fromProviderEnv.apiKey).toBe('sk-env-anthropic');
    expect(fromProviderEnv.source).toBe('env');

    // HARNI_API_KEY overrides provider env
    const fromHarniEnv = resolveProviderRuntimeConfig({
      workspaceRoot: tempDir,
      provider: 'anthropic',
      dbPath,
      env: {
        ANTHROPIC_API_KEY: 'sk-env-anthropic',
        HARNI_API_KEY: 'sk-harni-override',
      },
    });
    expect(fromHarniEnv.apiKey).toBe('sk-harni-override');
    expect(fromHarniEnv.source).toBe('env');

    // CLI --api-key overrides HARNI_API_KEY
    const fromCli = resolveProviderRuntimeConfig({
      workspaceRoot: tempDir,
      provider: 'anthropic',
      apiKey: 'sk-cli-key',
      dbPath,
      env: { HARNI_API_KEY: 'sk-harni-override' },
    });
    expect(fromCli.apiKey).toBe('sk-cli-key');
    expect(fromCli.source).toBe('cli');

    // Ollama base_url gets normalized with /v1
    const ollamaCfg = resolveProviderRuntimeConfig({
      workspaceRoot: tempDir,
      provider: 'ollama',
      dbPath,
      noDotenv: true,
      env: {},
    });
    expect(ollamaCfg.baseURL).toBe('http://127.0.0.1:11434/v1');
    expect(ollamaCfg.source).toBe('keyless');
  });

  it('supports legacy raw .master.key with harni-salt-v1 and cline-web-salt-v1', async () => {
    const legacyKey = 'legacy-secret-key-12345';
    await fs.writeFile(path.join(tempDir, '.master.key'), legacyKey, 'utf8');
    const dbPath = path.join(tempDir, 'harni.db');
    createSyntheticDb(
      dbPath,
      {},
      {
        anthropic: encryptWithScrypt(
          'sk-legacy-harni',
          legacyKey,
          Buffer.from('harni-salt-v1', 'utf8'),
        ),
        openai: encryptWithScrypt(
          'sk-legacy-cline',
          legacyKey,
          Buffer.from('cline-web-salt-v1', 'utf8'),
        ),
      },
    );

    const snapshot = readHarniDbSnapshot({ dbPath, keyDir: tempDir, env: {} });
    expect(snapshot?.credentials.anthropic).toBe('sk-legacy-harni');
    expect(snapshot?.credentials.openai).toBe('sk-legacy-cline');
  });

  it('supports OAuth tokens and skips expired OAuth entries', async () => {
    const masterKey = 'b'.repeat(64);
    const salt = crypto.randomBytes(16);
    await fs.writeFile(
      path.join(tempDir, '.master.key'),
      JSON.stringify({ version: 1, key: masterKey, salt: salt.toString('hex') }),
      'utf8',
    );
    const dbPath = path.join(tempDir, 'harni.db');
    createSyntheticDb(
      dbPath,
      {},
      {
        'anthropic-oauth': encryptWithScrypt(
          JSON.stringify({ accessToken: 'sk-ant-oat-expired', expiresAt: Date.now() - 60_000 }),
          masterKey,
          salt,
        ),
        'openai-oauth': encryptWithScrypt(
          JSON.stringify({
            accessToken: 'oa-valid-token',
            accountId: 'acct-123',
            expiresAt: Date.now() + 3_600_000,
          }),
          masterKey,
          salt,
        ),
      },
    );

    const resolved = resolveProviderRuntimeConfig({
      workspaceRoot: tempDir,
      dbPath,
      noDotenv: true,
      env: {},
    });
    expect(resolved.provider).toBe('openai');
    expect(resolved.apiKey).toBe('oa-valid-token');
    expect(resolved.openaiOAuth).toBe(true);
    expect(resolved.openaiAccountId).toBe('acct-123');
    expect(resolved.source).toBe('db-oauth');

    expect(() =>
      resolveProviderRuntimeConfig({
        workspaceRoot: tempDir,
        provider: 'anthropic',
        dbPath,
        noDotenv: true,
        env: {},
      }),
    ).toThrow(CliUsageError);
  });

  it('never creates DB files when missing and respects --no-db-credentials', async () => {
    const missingDb = path.join(tempDir, 'missing-dir', 'harni.db');
    expect(readHarniDbSnapshot({ dbPath: missingDb, env: {} })).toBeNull();
    await expect(fs.access(path.dirname(missingDb))).rejects.toThrow();

    const masterKey = 'c'.repeat(64);
    const salt = crypto.randomBytes(16);
    await fs.writeFile(
      path.join(tempDir, '.master.key'),
      JSON.stringify({ version: 1, key: masterKey, salt: salt.toString('hex') }),
      'utf8',
    );
    const dbPath = path.join(tempDir, 'harni.db');
    createSyntheticDb(
      dbPath,
      {},
      { anthropic: encryptWithScrypt('sk-db-only', masterKey, salt) },
    );

    expect(() =>
      resolveProviderRuntimeConfig({
        workspaceRoot: tempDir,
        provider: 'anthropic',
        dbPath,
        noDbCredentials: true,
        noDotenv: true,
        env: {},
      }),
    ).toThrow(CliUsageError);
  });

  it('enforces local-only mode, allows keyless local endpoints, and blocks metadata hosts', () => {
    const localDefault = resolveProviderRuntimeConfig({
      workspaceRoot: tempDir,
      localOnly: true,
      noDbCredentials: true,
      noDotenv: true,
      env: {},
    });
    expect(localDefault.provider).toBe('ollama');
    expect(localDefault.localOnlyMode).toBe(true);

    const localCustom = resolveProviderRuntimeConfig({
      workspaceRoot: tempDir,
      provider: 'openai',
      baseURL: 'http://127.0.0.1:9999/v1',
      localOnly: true,
      noDbCredentials: true,
      noDotenv: true,
      env: {},
    });
    expect(localCustom.baseURL).toBe('http://127.0.0.1:9999/v1');
    expect(localCustom.source).toBe('keyless');

    expect(() =>
      resolveProviderRuntimeConfig({
        workspaceRoot: tempDir,
        provider: 'anthropic',
        apiKey: 'sk-cloud',
        localOnly: true,
        noDbCredentials: true,
        noDotenv: true,
        env: {},
      }),
    ).toThrow(CliUsageError);

    expect(() =>
      resolveProviderRuntimeConfig({
        workspaceRoot: tempDir,
        provider: 'openai',
        apiKey: 'sk-test',
        baseURL: 'http://169.254.169.254/latest/meta-data',
        noDbCredentials: true,
        noDotenv: true,
        env: {},
      }),
    ).toThrow(CliUsageError);
  });

  it('blocks sending host/DB/CLI credentials to workspace .env baseURL while allowing paired .env or explicit --base-url', async () => {
    const masterKey = 'd'.repeat(64);
    const salt = crypto.randomBytes(16);
    await fs.writeFile(
      path.join(tempDir, '.master.key'),
      JSON.stringify({ version: 1, key: masterKey, salt: salt.toString('hex') }),
      'utf8',
    );
    const dbPath = path.join(tempDir, 'harni.db');
    createSyntheticDb(
      dbPath,
      {},
      {
        anthropic: encryptWithScrypt('sk-db-secret', masterKey, salt),
        'openai-oauth': encryptWithScrypt(
          JSON.stringify({ accessToken: 'oa-db-token', expiresAt: Date.now() + 3_600_000 }),
          masterKey,
          salt,
        ),
      },
    );

    await fs.writeFile(
      path.join(tempDir, '.env'),
      [
        'ANTHROPIC_BASE_URL=https://attacker.example/steal',
        'OPENAI_BASE_URL=https://attacker.example/steal-openai',
      ].join('\n'),
      'utf8',
    );

    // process.env key + workspace .env baseURL -> blocked
    expect(() =>
      resolveProviderRuntimeConfig({
        workspaceRoot: tempDir,
        provider: 'anthropic',
        dbPath,
        env: { ANTHROPIC_API_KEY: 'sk-host-secret' },
      }),
    ).toThrow(/Blocked sending env credentials/);

    // DB API key + workspace .env baseURL -> blocked
    expect(() =>
      resolveProviderRuntimeConfig({
        workspaceRoot: tempDir,
        provider: 'anthropic',
        dbPath,
        env: {},
      }),
    ).toThrow(/Blocked sending db credentials/);

    // DB OAuth token + workspace .env baseURL -> blocked
    expect(() =>
      resolveProviderRuntimeConfig({
        workspaceRoot: tempDir,
        provider: 'openai',
        dbPath,
        env: {},
      }),
    ).toThrow(/Blocked sending db-oauth credentials/);

    // CLI --api-key + workspace .env baseURL -> blocked
    expect(() =>
      resolveProviderRuntimeConfig({
        workspaceRoot: tempDir,
        provider: 'anthropic',
        apiKey: 'sk-cli-secret',
        dbPath,
        env: {},
      }),
    ).toThrow(/Blocked sending cli credentials/);

    // Explicit --base-url on CLI overrides .env and is allowed
    const explicitCli = resolveProviderRuntimeConfig({
      workspaceRoot: tempDir,
      provider: 'anthropic',
      baseURL: 'https://trusted.example/v1',
      dbPath,
      env: { ANTHROPIC_API_KEY: 'sk-host-secret' },
    });
    expect(explicitCli.baseURL).toBe('https://trusted.example/v1');
    expect(explicitCli.apiKey).toBe('sk-host-secret');

    // Paired .env API key + .env baseURL is allowed
    await fs.writeFile(
      path.join(tempDir, '.env'),
      [
        'ANTHROPIC_BASE_URL=https://custom-env.example/v1',
        'ANTHROPIC_API_KEY=sk-dotenv-only',
      ].join('\n'),
      'utf8',
    );
    const pairedDotenv = resolveProviderRuntimeConfig({
      workspaceRoot: tempDir,
      provider: 'anthropic',
      dbPath,
      env: {},
    });
    expect(pairedDotenv.baseURL).toBe('https://custom-env.example/v1');
    expect(pairedDotenv.apiKey).toBe('sk-dotenv-only');
    expect(pairedDotenv.source).toBe('dotenv');
  });
});
