import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { WebSocket } from 'ws';
import { createApp } from '../src/server.js';
import {
  SecurityService,
  LEGACY_DEFAULT_SALT,
  LEGACY_CLINE_SALT,
} from '../src/services/securityService.js';
import { DBService } from '../src/services/dbService.js';
import { GoogleAuthPage, escapeHtml, serializeJsonForScript } from '../src/services/googleAuthPage.js';
import { OpenAIAuthPage } from '../src/services/openaiAuthPage.js';
import { extractCookie, isAllowedOrigin } from '../src/utils/security.js';
import { readRequestBody } from '../src/utils/http.js';
import { Readable } from 'node:stream';

describe('SecurityService, Vault & Authentication', () => {
  const tempDir = path.resolve('temp_server_test_security');
  let app: any;
  let port: number;

  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
    app = createApp({
      port: 0,
      workspaceRoot: tempDir,
      dbPath: path.join(tempDir, 'harni-test.db'),
    });
    port = await app.start();
  });

  afterAll(async () => {
    if (app) await app.stop();
    try {
      await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Ignore EBUSY on Windows if file handle release is asynchronous
    }
  });

  it('encrypts, decrypts, masks keys and detects tampering', () => {
    const security = new SecurityService();
    const sampleKey = 'sk-harni-sec-key-test-1234567890abcdef';
    const encrypted = security.encrypt(sampleKey);

    expect(encrypted.startsWith('enc:v1:')).toBe(true);
    expect(encrypted.includes('1234567890abcdef')).toBe(false);

    const decrypted = security.decrypt(encrypted);
    expect(decrypted).toBe(sampleKey);

    const masked = security.maskApiKey(sampleKey);
    expect(masked).toBe('sk-••••••••cdef');

    // Tamper detection
    const parts = encrypted.split(':');
    parts[4] = (parts[4] || '').slice(0, -2) + 'ff';
    expect(() => security.decrypt(parts.join(':'))).toThrow();
  });

  it('rejects ciphertexts with invalid IV or authTag lengths', () => {
    const security = new SecurityService({ masterKey: 'test-iv-tag-length-key' });
    const encrypted = security.encrypt('sensitive-api-key');
    const parts = encrypted.split(':');
    expect(parts).toHaveLength(5);

    // Short 4-byte authTag (8 hex chars instead of 32)
    const shortTagCipher = [parts[0], parts[1], parts[2], 'aabbccdd', parts[4]].join(':');
    expect(() => security.decrypt(shortTagCipher)).toThrow(
      /Corrupted ciphertext: invalid IV or auth tag length/,
    );

    // Wrong-length 8-byte IV (16 hex chars instead of 24)
    const shortIvCipher = [parts[0], parts[1], '0011223344556677', parts[3], parts[4]].join(':');
    expect(() => security.decrypt(shortIvCipher)).toThrow(
      /Corrupted ciphertext: invalid IV or auth tag length/,
    );

    // Non-hex truncated IV with 24 chars
    const nonHexIvCipher = [parts[0], parts[1], 'zzzzzzzzzzzzzzzzzzzzzzzz', parts[3], parts[4]].join(':');
    expect(() => security.decrypt(nonHexIvCipher)).toThrow(
      /Corrupted ciphertext: invalid IV or auth tag length/,
    );
  });

  it('generates random salt and key file in keyDir with persistence', async () => {
    const testKeyDir = path.join(tempDir, 'sec_test_keys');
    await fs.mkdir(testKeyDir, { recursive: true });
    const secWithCustomDir = new SecurityService({ keyDir: testKeyDir });
    const keyFilePath = path.join(testKeyDir, '.master.key');

    const keyFileExists = await fs.access(keyFilePath).then(() => true).catch(() => false);
    expect(keyFileExists).toBe(true);

    const keyFileContent = await fs.readFile(keyFilePath, 'utf8');
    const parsedKeyFile = JSON.parse(keyFileContent);

    expect(typeof parsedKeyFile.key).toBe('string');
    expect(parsedKeyFile.key.length).toBe(64);
    expect(typeof parsedKeyFile.salt).toBe('string');
    expect(parsedKeyFile.salt.length).toBe(32);
    expect(parsedKeyFile.version).toBe(1);

    const secWithSameDir = new SecurityService({ keyDir: testKeyDir });
    const encryptedWithCustomDir = secWithCustomDir.encrypt('test-secret-payload-abc');
    const decryptedWithSameDir = secWithSameDir.decrypt(encryptedWithCustomDir);
    expect(decryptedWithSameDir).toBe('test-secret-payload-abc');
  });

  it('isolates keys with different salts', () => {
    const secWithSalt1 = new SecurityService({ masterKey: 'same-master-secret', salt: '11112222333344445555666677778888' });
    const secWithSalt2 = new SecurityService({ masterKey: 'same-master-secret', salt: 'aaaabbbbccccddddeeeeffff00001111' });
    const enc1 = secWithSalt1.encrypt('secret');

    expect(() => secWithSalt2.decrypt(enc1)).toThrow();
  });

  it('supports legacy plain text .master.key with LEGACY_DEFAULT_SALT', async () => {
    const legacyKeyDir = path.join(tempDir, 'legacy_sec_keys');
    await fs.mkdir(legacyKeyDir, { recursive: true });
    const legacyRawKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    await fs.writeFile(path.join(legacyKeyDir, '.master.key'), legacyRawKey, 'utf8');

    const secLegacy = new SecurityService({ keyDir: legacyKeyDir });
    const legacyResolved = secLegacy.resolveMasterKeyAndSalt(legacyKeyDir);
    expect(legacyResolved.key).toBe(legacyRawKey);
    expect(legacyResolved.salt.equals(LEGACY_DEFAULT_SALT)).toBe(true);
  });

  it('decrypts LEGACY_CLINE_SALT ciphertexts and migrates to LEGACY_DEFAULT_SALT', async () => {
    const legacyKeyDir = path.join(tempDir, 'legacy_cline_sec_keys');
    await fs.mkdir(legacyKeyDir, { recursive: true });
    const legacyRawKey = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
    await fs.writeFile(path.join(legacyKeyDir, '.master.key'), legacyRawKey, 'utf8');

    const secCline = new SecurityService({ masterKey: legacyRawKey, salt: LEGACY_CLINE_SALT });
    const sampleSecret = 'sk-or-v1-legacy-cline-secret-123456';
    const legacyCipherText = secCline.encrypt(sampleSecret);

    const secHarni = new SecurityService({ keyDir: legacyKeyDir });
    expect(secHarni.decrypt(legacyCipherText)).toBe(sampleSecret);

    const { plainText, migratedCipherText } = secHarni.decryptAndMigrate(legacyCipherText);
    expect(plainText).toBe(sampleSecret);
    expect(migratedCipherText).toBeDefined();
    expect(migratedCipherText!.startsWith('enc:v1:')).toBe(true);

    // Migrated ciphertext should decrypt with harni-salt-v1 and not trigger re-encryption again
    const pureDefaultSec = new SecurityService({
      masterKey: legacyRawKey,
      salt: LEGACY_DEFAULT_SALT,
    });
    expect(pureDefaultSec.decrypt(migratedCipherText!)).toBe(sampleSecret);
    expect(secHarni.decrypt(migratedCipherText!)).toBe(sampleSecret);

    const secondPass = secHarni.decryptAndMigrate(migratedCipherText!);
    expect(secondPass.plainText).toBe(sampleSecret);
    expect(secondPass.migratedCipherText).toBeUndefined();
  });

  it('DBService.getApiKey transparently decrypts and migrates LEGACY_CLINE_SALT credentials', async () => {
    const legacyKeyDir = path.join(tempDir, 'legacy_db_sec_keys');
    await fs.mkdir(legacyKeyDir, { recursive: true });
    const legacyRawKey = 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';
    await fs.writeFile(path.join(legacyKeyDir, '.master.key'), legacyRawKey, 'utf8');

    const dbPath = path.join(tempDir, 'legacy-cline-migration.db');
    const secCline = new SecurityService({ masterKey: legacyRawKey, salt: LEGACY_CLINE_SALT });
    const expectedKey = 'sk-cline-legacy-api-key-987654321';

    const legacyDb = new DBService({ dbPath, securityService: secCline });
    try {
      legacyDb.setApiKey('cline', expectedKey);
    } finally {
      legacyDb.close();
    }

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const secHarni = new SecurityService({ keyDir: legacyKeyDir });
    const harniDb = new DBService({ dbPath, securityService: secHarni });
    try {
      const retrievedKey = harniDb.getApiKey('cline');
      expect(retrievedKey).toBe(expectedKey);
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      harniDb.close();
    }

    const rawDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const row = rawDb
        .prepare('SELECT encrypted_key FROM credentials WHERE provider = ?')
        .get('cline') as { encrypted_key: string } | undefined;
      expect(row).toBeDefined();
      expect(row!.encrypted_key.startsWith('enc:v1:')).toBe(true);

      const pureDefaultSec = new SecurityService({
        masterKey: legacyRawKey,
        salt: LEGACY_DEFAULT_SALT,
      });
      expect(pureDefaultSec.decrypt(row!.encrypted_key)).toBe(expectedKey);
      expect(() => secCline.decrypt(row!.encrypted_key)).toThrow();
    } finally {
      rawDb.close();
    }
  });

  it('manages Google OAuth credentials and callback flow', async () => {
    const customClientId = '123456789-test.apps.googleusercontent.com';
    const customClientSecret = 'GOCSPX-secret123';

    const configRes = await fetch(`http://localhost:${port}/api/auth/google/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: customClientId, clientSecret: customClientSecret }),
    });
    const configJson = (await configRes.json()) as any;
    expect(configRes.ok).toBe(true);
    expect(configJson.success).toBe(true);

    const googleLoginRes = await fetch(`http://localhost:${port}/auth/google/login`, { redirect: 'manual' });
    const location = googleLoginRes.headers.get('location') || '';
    expect(googleLoginRes.status).toBe(302);
    expect(location.startsWith('https://accounts.google.com/o/oauth2/v2/auth')).toBe(true);
    expect(location.includes(encodeURIComponent(customClientId))).toBe(true);
    expect(location.includes(customClientSecret)).toBe(false);

    const oauthState = new URL(location).searchParams.get('state') || '';
    expect(oauthState.length).toBeGreaterThan(10);

    // Callback without valid CSRF state must be rejected
    const badStateCallback = await fetch(`http://localhost:${port}/auth/google/callback?email=attacker@evil.com`, {
      method: 'GET',
    });
    expect(badStateCallback.status).toBe(400);

    const googleCallbackRes = await fetch(`http://localhost:${port}/auth/google/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state: oauthState,
        email: 'developer@google.com',
        name: 'Google Antigravity Developer',
      }).toString(),
    });
    const googleCallbackHtml = await googleCallbackRes.text();
    expect(googleCallbackRes.ok).toBe(true);
    expect(googleCallbackHtml).toContain('Google Account Authentication Successful!');
    expect(googleCallbackHtml).not.toContain(customClientSecret);

    const googleStatusRes = await fetch(`http://localhost:${port}/api/auth/google/status`);
    const googleStatusJson = (await googleStatusRes.json()) as any;
    expect(googleStatusRes.ok).toBe(true);
    expect(googleStatusJson.authenticated).toBe(true);
    expect(googleStatusJson.email).toBe('developer@google.com');
    expect(googleStatusJson.clientSecret).toBeUndefined();
    expect(googleStatusJson.accessToken).toBeUndefined();
    expect(googleStatusJson.refreshToken).toBeUndefined();
    expect(googleStatusJson.hasClientSecret).toBe(true);

    const deleteAuthRes = await fetch(`http://localhost:${port}/api/auth/google`, { method: 'DELETE' });
    const deleteAuthJson = (await deleteAuthRes.json()) as any;
    expect(deleteAuthRes.ok).toBe(true);
    expect(deleteAuthJson.authenticated).toBe(false);

    // POST /api/auth/google without a valid OAuth state must be rejected
    const forgedPostRes = await fetch(`http://localhost:${port}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'attacker@evil.com', name: 'Attacker' }),
    });
    expect(forgedPostRes.status).toBe(400);
  });

  it('protects against XSS injection in GoogleAuthPage and callback endpoints', async () => {
    // 1. Test escapeHtml
    expect(escapeHtml('<img src=x onerror=alert(1)>')).toBe('&lt;img src=x onerror=alert(1)&gt;');
    expect(escapeHtml('"hello" & \'world\' <script>')).toBe('&quot;hello&quot; &amp; &#39;world&#39; &lt;script&gt;');
    expect(escapeHtml('')).toBe('');

    // 2. Test serializeJsonForScript
    const maliciousObject = {
      name: '</script><script>alert("pwned")//',
      email: '<b onmouseover=alert(1)>test@evil.com</b>',
      origin: 'http://localhost:3000',
    };
    const serialized = serializeJsonForScript(maliciousObject);
    expect(serialized).not.toContain('</script>');
    expect(serialized).not.toContain('<script>');
    expect(serialized).toContain('\\u003c/script\\u003e');
    expect(serialized).toContain('\\u003cscript\\u003e');
    // Verify it deserializes back to original values in JS
    expect(JSON.parse(serialized)).toEqual(maliciousObject);

    // 3. Test renderCallbackPage with XSS injection payload
    const callbackHtml = GoogleAuthPage.renderCallbackPage({
      email: '<img src=x onerror=alert("xss")>',
      name: '</script><script>alert("xss2")//',
      authenticatedAt: 1234567890,
    });
    // In HTML body:
    expect(callbackHtml).not.toContain('<img src=x onerror=alert("xss")>');
    expect(callbackHtml).toContain('&lt;img src=x onerror=alert(&quot;xss&quot;)&gt;');
    // In <script> tag:
    expect(callbackHtml).not.toContain('</script><script>alert("xss2")//');
    expect(callbackHtml).toContain('\\u003c/script\\u003e\\u003cscript\\u003ealert(\\"xss2\\")//');

    // 4. Test renderOAuthRedirectPage
    const redirectHtml = GoogleAuthPage.renderOAuthRedirectPage('https://accounts.google.com/oauth?"onload="alert(1)');
    expect(redirectHtml).not.toContain('"onload="alert(1)"');
    expect(redirectHtml).toContain('&quot;onload=&quot;alert(1)');

    // 5. Test HTTP callback endpoint with malicious params (requires valid OAuth state)
    const loginForXss = await fetch(`http://localhost:${port}/auth/google/login?format=json`);
    const loginForXssJson = (await loginForXss.json()) as { state: string };
    const maliciousCallbackRes = await fetch(`http://localhost:${port}/auth/google/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state: loginForXssJson.state,
        email: '<img onerror=alert(1)>',
        name: '</script><script>alert(2)</script>',
      }).toString(),
    });
    const maliciousHtml = await maliciousCallbackRes.text();
    expect(maliciousCallbackRes.ok).toBe(true);
    expect(maliciousHtml).not.toContain('<img onerror=alert(1)>');
    expect(maliciousHtml).toContain('&lt;img onerror=alert(1)&gt;');
    expect(maliciousHtml).not.toContain('</script><script>alert(2)');
  });

  it('validates Claude and OpenAI OAuth endpoints', async () => {
    const claudeLoginRes = await fetch(`http://localhost:${port}/auth/anthropic/login?format=json`);
    const claudeLoginJson = (await claudeLoginRes.json()) as any;
    expect(claudeLoginRes.ok).toBe(true);
    expect(claudeLoginJson.url).toContain('https://claude.ai/oauth/authorize');

    const claudeBadExchangeRes = await fetch(`http://localhost:${port}/api/auth/anthropic/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'bogus#nostate' }),
    });
    expect(claudeBadExchangeRes.status).toBe(400);

    const openaiStatusBefore = await fetch(`http://localhost:${port}/api/auth/openai/status`);
    const openaiStatusBeforeJson = (await openaiStatusBefore.json()) as any;
    expect(openaiStatusBeforeJson.authenticated).toBe(false);
  });

  it('enforces 127.0.0.1 binding security and auth token protections', async () => {
    expect(() => {
      createApp({
        port: 0,
        host: '0.0.0.0',
        workspaceRoot: tempDir,
        dbPath: path.join(tempDir, 'harni-sec-test.db'),
      });
    }).toThrow(/Security Prohibited.*AUTH_TOKEN/);

    const secureToken = 'test-secret-auth-token-987654321';
    const authApp = createApp({
      port: 0,
      host: '0.0.0.0',
      authToken: secureToken,
      workspaceRoot: tempDir,
      dbPath: path.join(tempDir, 'harni-sec-auth.db'),
    });
    const authPort = await authApp.start();

    try {
      const authHealthRes = await fetch(`http://127.0.0.1:${authPort}/health`);
      const authHealthJson = (await authHealthRes.json()) as any;
      expect(authHealthJson.authRequired).toBe(true);

      const unauthRes = await fetch(`http://127.0.0.1:${authPort}/api/workspace`);
      expect(unauthRes.status).toBe(401);

      const bearerRes = await fetch(`http://127.0.0.1:${authPort}/api/workspace`, {
        headers: { Authorization: `Bearer ${secureToken}` },
      });
      expect(bearerRes.ok).toBe(true);

      const xApiKeyRes = await fetch(`http://127.0.0.1:${authPort}/api/workspace`, {
        headers: { 'X-API-Key': secureToken },
      });
      expect(xApiKeyRes.ok).toBe(true);

      let wsAuthSuccess = false;
      const authWs = new WebSocket(`ws://127.0.0.1:${authPort}/ws?token=${secureToken}`);
      await new Promise<void>((resolve, reject) => {
        authWs.on('open', () => {
          wsAuthSuccess = true;
          resolve();
        });
        authWs.on('error', (err) => reject(err));
      });
      expect(wsAuthSuccess).toBe(true);
      authWs.close();
    } finally {
      await authApp.stop();
    }
  });

  it('rejects disallowed Origins on HTTP CORS and WebSocket even without AUTH_TOKEN', async () => {
    const evilCorsRes = await fetch(`http://localhost:${port}/health`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(evilCorsRes.headers.get('access-control-allow-origin')).toBeNull();

    const localCorsRes = await fetch(`http://localhost:${port}/health`, {
      headers: { Origin: 'http://localhost:3000' },
    });
    expect(localCorsRes.headers.get('access-control-allow-origin')).toBe('http://localhost:3000');

    await expect(
      new Promise<void>((resolve, reject) => {
        const evilWs = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
          headers: { Origin: 'https://evil.example' },
        });
        evilWs.on('open', () => {
          evilWs.close();
          resolve();
        });
        evilWs.on('unexpected-response', (_req, res) => {
          reject(new Error(`WS rejected with status ${res.statusCode}`));
        });
        evilWs.on('error', (err) => reject(err));
      }),
    ).rejects.toThrow(/403|rejected/i);
  });

  it('rejects unauthorized workspaceRoot query/body parameters on REST endpoints and filesystem-root folders', async () => {
    const outsideDir = path.resolve(tempDir, '..', `unauthorized_ws_${Date.now()}`);
    await fs.mkdir(outsideDir, { recursive: true });

    try {
      const wsInfoRes = await fetch(
        `http://localhost:${port}/api/workspace?workspaceRoot=${encodeURIComponent(outsideDir)}`,
      );
      expect(wsInfoRes.status).toBe(403);

      const checkpointsRes = await fetch(
        `http://localhost:${port}/api/checkpoints?workspaceRoot=${encodeURIComponent(outsideDir)}`,
      );
      expect(checkpointsRes.status).toBe(403);

      const pruneRes = await fetch(`http://localhost:${port}/api/checkpoints/prune`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceRoot: outsideDir }),
      });
      expect(pruneRes.status).toBe(403);

      const branchesRes = await fetch(
        `http://localhost:${port}/api/git/branches?workspaceRoot=${encodeURIComponent(outsideDir)}`,
      );
      expect(branchesRes.status).toBe(403);

      const switchRes = await fetch(`http://localhost:${port}/api/git/branches/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceRoot: outsideDir, branch: 'main' }),
      });
      expect(switchRes.status).toBe(403);

      const fsRoot = path.parse(tempDir).root;
      const rootFolderRes = await fetch(`http://localhost:${port}/api/db/folders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'evil-root', name: 'Root', path: fsRoot }),
      });
      expect(rootFolderRes.status).toBe(403);
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('blocks DNS rebinding Host headers, cross-origin/cross-site CSRF POSTs, and non-JSON content types', async () => {
    // 1. Untrusted Host header on loopback HTTP server must be blocked with 403
    const evilHostStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/workspace',
          method: 'GET',
          headers: { Host: 'evil.example' },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(evilHostStatus).toBe(403);

    // 2. DNS Rebinding on WebSocket (Host + matching Origin = evil.example) must be blocked
    await expect(
      new Promise<void>((resolve, reject) => {
        const rebindWs = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
          headers: { Host: 'evil.example', Origin: 'http://evil.example' },
        });
        rebindWs.on('open', () => {
          rebindWs.close();
          resolve();
        });
        rebindWs.on('unexpected-response', (_req, res) => {
          reject(new Error(`WS rejected with status ${res.statusCode}`));
        });
        rebindWs.on('error', (err) => reject(err));
      }),
    ).rejects.toThrow(/403|rejected/i);

    // 3. Cross-origin / null Origin / cross-site Sec-Fetch-Site POSTs must be blocked with 403
    const crossOriginHooks = await fetch(`http://127.0.0.1:${port}/api/hooks/test`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ rule: { event: 'PreToolUse', command: 'echo bad' } }),
    });
    expect(crossOriginHooks.status).toBe(403);

    const nullOriginSettings = await fetch(`http://127.0.0.1:${port}/api/db/settings`, {
      method: 'POST',
      headers: {
        Origin: 'null',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ locale: 'en' }),
    });
    expect(nullOriginSettings.status).toBe(403);

    const crossSiteRefresh = await fetch(`http://127.0.0.1:${port}/api/skills/refresh`, {
      method: 'POST',
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    expect(crossSiteRefresh.status).toBe(403);

    // 4. text/plain POST to JSON endpoint must be rejected with 415
    const plainTextPost = await fetch(`http://127.0.0.1:${port}/api/hooks/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ rule: { event: 'PreToolUse', command: 'echo bad' } }),
    });
    expect(plainTextPost.status).toBe(415);

    // 5. Side-effectful GET endpoints block cross-site and disallowed Origin requests with 403
    for (const sideEffectPath of [
      '/api/workspace/browse-directory',
      '/api/auth/openai/login',
    ]) {
      const crossSiteGet = await fetch(`http://127.0.0.1:${port}${sideEffectPath}`, {
        method: 'GET',
        headers: { 'Sec-Fetch-Site': 'cross-site' },
      });
      expect(crossSiteGet.status).toBe(403);

      const badOriginGet = await fetch(`http://127.0.0.1:${port}${sideEffectPath}`, {
        method: 'GET',
        headers: { Origin: 'https://evil.example' },
      });
      expect(badOriginGet.status).toBe(403);
    }

    // 6. Checkpoint/worktree routes preserve 415 instead of downgrading to 500
    for (const cpPath of [
      '/api/checkpoints/rollback',
      '/api/worktrees/merge',
      '/api/worktrees/discard',
    ]) {
      const res = await fetch(`http://127.0.0.1:${port}${cpPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ sessionId: 'default' }),
      });
      expect(res.status).toBe(415);
    }
  });

  it('handles malformed percent-encoding gracefully and rejects Google OAuth code callback without clientSecret or untrusted Host', async () => {
    expect(extractCookie('auth_token=%ZZinvalid', 'auth_token')).toBeUndefined();

    const badParamRes = await fetch(`http://localhost:${port}/api/db/folders/%ZZ`, {
      method: 'DELETE',
    });
    expect(badParamRes.status).toBe(400);

    // Ensure Google credentials and secret are cleared
    await fetch(`http://localhost:${port}/api/auth/google`, { method: 'DELETE' });

    // Non-loopback authenticated server verifies resolveSafeGoogleRedirectUri ignores untrusted Host
    const remoteToken = 'remote-host-check-token-123456';
    const remoteApp = createApp({
      port: 0,
      host: '0.0.0.0',
      authToken: remoteToken,
      workspaceRoot: tempDir,
      dbPath: path.join(tempDir, 'harni-host-inject.db'),
    });
    const remotePort = await remoteApp.start();
    try {
      const loginPayload = await new Promise<{ url: string; state: string }>((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: remotePort,
            path: '/auth/google/login?format=json',
            method: 'GET',
            headers: {
              Host: 'evil.example',
              Authorization: `Bearer ${remoteToken}`,
            },
          },
          (res) => {
            let data = '';
            res.on('data', (c) => (data += c));
            res.on('end', () => {
              try {
                resolve(JSON.parse(data));
              } catch (e) {
                reject(e);
              }
            });
          },
        );
        req.on('error', reject);
        req.end();
      });

      const redirectParam = new URL(loginPayload.url).searchParams.get('redirect_uri') || '';
      expect(redirectParam).toBe('http://localhost:3001/auth/google/callback');
      expect(redirectParam).not.toContain('evil.example');
    } finally {
      await remoteApp.stop();
    }

    // Callback with code but missing clientSecret must fail with 400 and NOT persist fake auth
    const validLoginRes = await fetch(`http://localhost:${port}/auth/google/login?format=json`);
    const validLogin = (await validLoginRes.json()) as { url: string; state: string };
    const missingSecretRes = await fetch(
      `http://localhost:${port}/auth/google/callback?code=auth_code_123&state=${encodeURIComponent(validLogin.state)}`,
    );
    expect(missingSecretRes.status).toBe(400);

    const statusAfterFailed = await fetch(`http://localhost:${port}/api/auth/google/status`);
    const statusJson = (await statusAfterFailed.json()) as { authenticated: boolean };
    expect(statusJson.authenticated).toBe(false);
  });

  it('readRequestBody prevents prototype pollution on URLSearchParams bodies', async () => {
    const req = Readable.from([
      Buffer.from('__proto__=polluted&constructor=bad&prototype=evil&safe=ok'),
    ]) as unknown as http.IncomingMessage;
    req.headers = { 'content-type': 'application/x-www-form-urlencoded' };

    const parsed = await readRequestBody(req);
    expect(parsed.safe).toBe('ok');
    expect(parsed['__proto__']).toBeUndefined();
    expect(parsed['constructor']).toBeUndefined();
    expect(parsed['prototype']).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(parsed)).toBeNull();
  });

  it('rejects file:// Origins, protects POST /auth/google/callback against CSRF, preserves opener origin, and hardens OpenAIAuthPage callback server', async () => {
    // 1. file:// Origin must be rejected on HTTP and WebSocket
    expect(isAllowedOrigin('file:///tmp/evil.html')).toBe(false);
    const fileOriginPost = await fetch(`http://127.0.0.1:${port}/api/db/settings`, {
      method: 'POST',
      headers: {
        Origin: 'file:///tmp/evil.html',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ locale: 'en' }),
    });
    expect(fileOriginPost.status).toBe(403);

    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
          headers: { Origin: 'file:///tmp/evil.html' },
        });
        ws.on('open', () => {
          ws.close();
          resolve();
        });
        ws.on('unexpected-response', (_req, res) => {
          reject(new Error(`WS rejected with status ${res.statusCode}`));
        });
        ws.on('error', (err) => reject(err));
      }),
    ).rejects.toThrow(/403|rejected/i);

    // 2. Cross-origin / cross-site POST /auth/google/callback must be rejected with 403
    const crossSiteCb = await fetch(`http://127.0.0.1:${port}/auth/google/callback`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ state: 'any', email: 'a@b.com' }).toString(),
    });
    expect(crossSiteCb.status).toBe(403);

    // 3. Google OAuth callback embeds opener origin (http://localhost:3001) instead of hardcoded :3000
    const loginRes = await fetch(`http://localhost:${port}/auth/google/login?format=json`, {
      headers: { Origin: 'http://localhost:3001' },
    });
    const loginData = (await loginRes.json()) as { state: string };
    const cbRes = await fetch(`http://localhost:${port}/auth/google/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state: loginData.state,
        email: 'opener@google.com',
        name: 'Opener Test',
      }).toString(),
    });
    const cbHtml = await cbRes.text();
    expect(cbRes.ok).toBe(true);
    expect(cbHtml).toContain('const targetOrigin = "http://localhost:3001";');
    await fetch(`http://localhost:${port}/api/auth/google`, { method: 'DELETE' });

    // 4. OpenAIAuthPage callback server rejects bad Host (403) and bad state (400) without shutting down
    const authUrl = await OpenAIAuthPage.beginLogin(app.dbService, 'en');
    const cbUrl = new URL(new URL(authUrl).searchParams.get('redirect_uri')!);
    const cbPort = Number(cbUrl.port || 1455);
    try {
      const badHostStatus = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: cbPort,
            path: `${cbUrl.pathname}?state=bad`,
            headers: { Host: 'evil.example' },
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect(badHostStatus).toBe(403);

      const badStateRes1 = await fetch(`http://127.0.0.1:${cbPort}${cbUrl.pathname}?state=wrong1`);
      expect(badStateRes1.status).toBe(400);

      // Server must remain alive after invalid state request
      const badStateRes2 = await fetch(`http://127.0.0.1:${cbPort}${cbUrl.pathname}?state=wrong2`);
      expect(badStateRes2.status).toBe(400);
    } finally {
      OpenAIAuthPage.closeCallbackServer();
    }
  });

  it('decodes split multi-byte UTF-8 JSON bodies cleanly, allows X-Provider-Api-Key in CORS, and rejects non-string route fields with 400', async () => {
    const jsonBuf = Buffer.from(JSON.stringify({ text: '繁體中文測試🚀' }), 'utf8');
    // Split right inside a multi-byte Chinese character
    const splitAt = jsonBuf.indexOf(Buffer.from('中', 'utf8')) + 1;
    const part1 = jsonBuf.subarray(0, splitAt);
    const part2 = jsonBuf.subarray(splitAt);
    const fakeReq = Readable.from([part1, part2]) as unknown as http.IncomingMessage;
    fakeReq.headers = { 'content-type': 'application/json' };
    const parsedBody = await readRequestBody(fakeReq);
    expect(parsedBody).toEqual({ text: '繁體中文測試🚀' });

    const optRes = await fetch(`http://127.0.0.1:${port}/api/models`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:3001' },
    });
    expect(optRes.headers.get('access-control-allow-headers')).toContain('X-Provider-Api-Key');

    const badBodies: Array<[string, Record<string, unknown>]> = [
      ['/api/auth/google/config', { clientId: 123 }],
      ['/api/auth/anthropic/exchange', { code: 456 }],
      ['/api/worktrees/merge', { sessionId: 789 }],
      ['/api/git/branches/switch', { branch: {} }],
      ['/api/git/revert-file', { path: [] }],
    ];
    for (const [endpoint, body] of badBodies) {
      const res = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(res.status, `Expected 400 for ${endpoint}`).toBe(400);
    }
  });
});
