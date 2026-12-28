import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { ToolCallMiddlewareContext, WorkflowPluginContext } from '@harni/types';
import {
  ExecuteCommandTool,
  ListFilesTool,
  ReadFileTool,
  ReplaceFileContentTool,
  SearchFilesTool,
  SecretGuard,
  ToolGuardPlugin,
  ToolRegistry,
  WriteFileTool,
  defaultSecretGuard,
  redactSecrets,
} from '../src/index.js';

describe('SecretGuard — Secret File Protection, Ignore Rules & Output Redaction', () => {
  const tempRoot = path.resolve('temp_test_secret_guard');
  const workspaceA = path.join(tempRoot, 'workspace-a');
  const workspaceB = path.join(tempRoot, 'workspace-b');

  const readTool = new ReadFileTool();
  const writeTool = new WriteFileTool();
  const editTool = new ReplaceFileContentTool();
  const listTool = new ListFilesTool();
  const searchTool = new SearchFilesTool();
  const execTool = new ExecuteCommandTool();

  beforeAll(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
    await fs.mkdir(path.join(workspaceA, 'certs'), { recursive: true });
    await fs.mkdir(path.join(workspaceA, 'src', 'ignored-sub'), { recursive: true });
    await fs.mkdir(path.join(workspaceA, 'private-vault'), { recursive: true });
    await fs.mkdir(path.join(workspaceA, 'logs'), { recursive: true });
    await fs.mkdir(workspaceB, { recursive: true });

    // Secret files in workspaceA
    await fs.writeFile(path.join(workspaceA, '.env'), 'OPENAI_API_KEY=sk-supersecret1234567890abcd\n', 'utf-8');
    await fs.writeFile(path.join(workspaceA, '.env.local'), 'DB_PASSWORD=top_secret_local_pw\n', 'utf-8');
    await fs.writeFile(path.join(workspaceA, '.env.test'), 'TEST_FLAG=allowed_by_harniignore\n', 'utf-8');
    await fs.writeFile(path.join(workspaceA, 'certs', 'server.key'), 'PRIVATE-KEY-CONTENT-DO-NOT-LEAK\n', 'utf-8');
    await fs.writeFile(path.join(workspaceA, 'id_rsa'), 'SSH-RSA-SECRET\n', 'utf-8');
    await fs.writeFile(path.join(workspaceA, 'secrets.json'), '{"secret":"needle_in_secret_json"}\n', 'utf-8');
    await fs.writeFile(path.join(workspaceA, 'service-account-prod.json'), '{"private_key":"secret"}\n', 'utf-8');

    // Allowed template files & regular source files
    await fs.writeFile(path.join(workspaceA, '.env.example'), 'API_KEY=your_key_here\nPORT=3001\n', 'utf-8');
    await fs.writeFile(path.join(workspaceA, '.env.sample'), 'DB_URL=postgres://user:pass@localhost/app\n', 'utf-8');
    await fs.writeFile(path.join(workspaceA, 'src', 'index.ts'), 'export const appName = "harni-needle";\n', 'utf-8');
    await fs.writeFile(path.join(workspaceA, 'src', 'secret.txt'), 'needle_in_sub_harniignore\n', 'utf-8');
    await fs.writeFile(path.join(workspaceA, 'src', 'ignored-sub', 'data.ts'), 'export const hidden = "harni-needle";\n', 'utf-8');
    await fs.writeFile(path.join(workspaceA, 'private-vault', 'notes.txt'), 'vault_secret_needle\n', 'utf-8');
    await fs.writeFile(path.join(workspaceA, 'logs', 'build.log'), 'Build succeeded: harni-needle\n', 'utf-8');
    await fs.writeFile(path.join(workspaceA, 'logs', 'important.log'), 'Important log: harni-needle\n', 'utf-8');

    // .harniignore and .gitignore in workspaceA
    await fs.writeFile(
      path.join(workspaceA, '.harniignore'),
      [
        '# Custom secret rules',
        'private-vault/',
        'src/secret.txt',
        '!.env.test',
      ].join('\n'),
      'utf-8',
    );
    await fs.writeFile(
      path.join(workspaceA, '.gitignore'),
      [
        '*.log',
        '!logs/important.log',
        'src/ignored-sub/',
      ].join('\n'),
      'utf-8',
    );

    // workspaceB has different .harniignore rules to verify cache isolation
    await fs.writeFile(path.join(workspaceB, 'only-b-secret.txt'), 'secret-in-b\n', 'utf-8');
    await fs.writeFile(path.join(workspaceB, 'src-b.ts'), 'export const b = 1;\n', 'utf-8');
    await fs.writeFile(path.join(workspaceB, '.harniignore'), 'only-b-secret.txt\n', 'utf-8');
  });

  afterAll(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  describe('1. Default Secret File Protection & Template Allowlisting', () => {
    it('blocks read_file on .env, .env.local, certs/server.key, id_rsa, secrets.json, and service-account*.json', async () => {
      const secretPaths = [
        '.env',
        '.env.local',
        'certs/server.key',
        'id_rsa',
        'secrets.json',
        'service-account-prod.json',
      ];

      for (const relPath of secretPaths) {
        const res = await readTool.execute({ path: relPath }, { workspaceRoot: workspaceA });
        expect(res.isError, `Expected read_file('${relPath}') to be blocked`).toBe(true);
        expect(String(res.output)).toContain('SecretGuard');
        expect(String(res.output)).not.toContain('sk-supersecret');
        expect(String(res.output)).not.toContain('PRIVATE-KEY-CONTENT');
        expect(String(res.output)).not.toContain('SSH-RSA-SECRET');
      }
    });

    it('blocks write_file and edit_file on protected secret files without modifying disk', async () => {
      const writeRes = await writeTool.execute(
        { path: '.env', content: 'OVERWRITTEN=true\n' },
        { workspaceRoot: workspaceA },
      );
      expect(writeRes.isError).toBe(true);
      expect(String(writeRes.output)).toContain('SecretGuard');

      const writeNewKey = await writeTool.execute(
        { path: 'certs/new.pem', content: 'NEW-KEY' },
        { workspaceRoot: workspaceA },
      );
      expect(writeNewKey.isError).toBe(true);

      const editRes = await editTool.execute(
        {
          path: 'secrets.json',
          targetContent: 'needle_in_secret_json',
          replacementContent: 'hacked',
        },
        { workspaceRoot: workspaceA },
      );
      expect(editRes.isError).toBe(true);
      expect(String(editRes.output)).toContain('SecretGuard');

      // Verify original .env and secrets.json are untouched
      const envDisk = await fs.readFile(path.join(workspaceA, '.env'), 'utf-8');
      expect(envDisk).toContain('sk-supersecret1234567890abcd');
      const secretsDisk = await fs.readFile(path.join(workspaceA, 'secrets.json'), 'utf-8');
      expect(secretsDisk).toContain('needle_in_secret_json');
    });

    it('allows reading .env.example, .env.sample, and normal source files', async () => {
      const exRes = await readTool.execute({ path: '.env.example' }, { workspaceRoot: workspaceA });
      expect(exRes.isError).toBeFalsy();
      expect(String(exRes.output)).toContain('API_KEY=your_key_here');

      const sampleRes = await readTool.execute({ path: '.env.sample' }, { workspaceRoot: workspaceA });
      expect(sampleRes.isError).toBeFalsy();
      expect(String(sampleRes.output)).toContain('DB_URL=');

      const tsRes = await readTool.execute({ path: 'src/index.ts' }, { workspaceRoot: workspaceA });
      expect(tsRes.isError).toBeFalsy();
      expect(String(tsRes.output)).toContain('harni-needle');
    });
  });

  describe('2. .harniignore & .gitignore Integration', () => {
    it('blocks files matched by .harniignore and supports !pattern negation override', async () => {
      const vaultRes = await readTool.execute(
        { path: 'private-vault/notes.txt' },
        { workspaceRoot: workspaceA },
      );
      expect(vaultRes.isError).toBe(true);
      expect(String(vaultRes.output)).toContain('.harniignore');

      const subSecretRes = await readTool.execute(
        { path: 'src/secret.txt' },
        { workspaceRoot: workspaceA },
      );
      expect(subSecretRes.isError).toBe(true);

      // !.env.test overrides default .env.* secret block
      const negatedRes = await readTool.execute(
        { path: '.env.test' },
        { workspaceRoot: workspaceA },
      );
      expect(negatedRes.isError).toBeFalsy();
      expect(String(negatedRes.output)).toContain('allowed_by_harniignore');
    });

    it('hides secrets, .harniignore, and .gitignore entries in list_files and search_files (including negated !rules)', async () => {
      const listRes = await listTool.execute({ path: '.' }, { workspaceRoot: workspaceA });
      expect(listRes.isError).toBeFalsy();
      const listed = String(listRes.output);

      expect(listed).toContain('src/index.ts');
      expect(listed).toContain('.env.example');
      expect(listed).toContain('.env.test');
      expect(listed).toContain('logs/important.log');

      expect(listed).not.toContain('.env\n');
      expect(listed).not.toContain('.env.local');
      expect(listed).not.toContain('server.key');
      expect(listed).not.toContain('id_rsa');
      expect(listed).not.toContain('secrets.json');
      expect(listed).not.toContain('private-vault');
      expect(listed).not.toContain('src/secret.txt');
      expect(listed).not.toContain('logs/build.log');
      expect(listed).not.toContain('ignored-sub');

      const searchRes = await searchTool.execute(
        { query: 'harni-needle' },
        { workspaceRoot: workspaceA },
      );
      expect(searchRes.isError).toBeFalsy();
      const searchOut = String(searchRes.output);
      expect(searchOut).toContain('src/index.ts');
      expect(searchOut).toContain('logs/important.log');
      expect(searchOut).not.toContain('logs/build.log');
      expect(searchOut).not.toContain('ignored-sub');
    });

    it('resolves root .gitignore / .harniignore rules properly when listing or searching a subdirectory', async () => {
      const subListRes = await listTool.execute({ path: 'src' }, { workspaceRoot: workspaceA });
      expect(subListRes.isError).toBeFalsy();
      const subListOut = String(subListRes.output);
      expect(subListOut).toContain('index.ts');
      expect(subListOut).not.toContain('secret.txt');
      expect(subListOut).not.toContain('ignored-sub');

      const subSearchRes = await searchTool.execute(
        { path: 'src', query: 'harni-needle' },
        { workspaceRoot: workspaceA },
      );
      expect(subSearchRes.isError).toBeFalsy();
      const subSearchOut = String(subSearchRes.output);
      expect(subSearchOut).toContain('index.ts');
      expect(subSearchOut).not.toContain('ignored-sub');

      // Direct listing of an ignored directory returns empty
      const ignoredDirRes = await listTool.execute(
        { path: 'private-vault' },
        { workspaceRoot: workspaceA },
      );
      expect(ignoredDirRes.isError).toBeFalsy();
      expect(String(ignoredDirRes.output)).toBe('(empty directory)');
    });

    it('allows direct read_file on .gitignore logs by default, and blocks when blockGitignoredOnDirectAccess is true', async () => {
      const defaultRead = await readTool.execute(
        { path: 'logs/build.log' },
        { workspaceRoot: workspaceA },
      );
      expect(defaultRead.isError).toBeFalsy();

      const strictGuard = new SecretGuard({ blockGitignoredOnDirectAccess: true });
      const strictRead = await readTool.execute(
        { path: 'logs/build.log' },
        { workspaceRoot: workspaceA, secretGuard: strictGuard },
      );
      expect(strictRead.isError).toBe(true);
      expect(String(strictRead.output)).toContain('.gitignore');
    });
  });

  describe('3. Multi-Workspace Cache Isolation, Windows Normalization & Custom Options', () => {
    it('isolates cached rules across workspaces and invalidates cache on mtime change', async () => {
      await defaultSecretGuard.loadWorkspaceRules(workspaceA);
      await defaultSecretGuard.loadWorkspaceRules(workspaceB);

      // workspaceA has private-vault/ blocked, workspaceB does not
      expect(
        defaultSecretGuard.checkPathSync('private-vault/notes.txt', 'read', false, workspaceA).blocked,
      ).toBe(true);
      expect(
        defaultSecretGuard.checkPathSync('only-b-secret.txt', 'read', false, workspaceA).blocked,
      ).toBe(false);

      // workspaceB has only-b-secret.txt blocked
      expect(
        defaultSecretGuard.checkPathSync('only-b-secret.txt', 'read', false, workspaceB).blocked,
      ).toBe(true);

      // Update workspaceB .harniignore and bump mtime
      const bIgnorePath = path.join(workspaceB, '.harniignore');
      await fs.writeFile(bIgnorePath, 'only-b-secret.txt\nsrc-b.ts\n', 'utf-8');
      const futureTime = new Date(Date.now() + 5000);
      await fs.utimes(bIgnorePath, futureTime, futureTime);

      const checkAfterUpdate = await defaultSecretGuard.checkPath(
        'src-b.ts',
        workspaceB,
        'read',
      );
      expect(checkAfterUpdate.blocked).toBe(true);
      expect(checkAfterUpdate.reason).toBe('harniignore');
    });

    it('normalizes Windows backslashes and leading ./ and respects custom options', async () => {
      const guard = new SecretGuard({
        extraDenyPatterns: ['*.internal'],
        extraAllowPatterns: ['certs/public-allow.key'],
      });
      await guard.loadWorkspaceRules(workspaceA);

      expect(guard.checkPathSync('certs\\server.key', 'read', false, workspaceA).blocked).toBe(true);
      expect(guard.checkPathSync('./.env', 'read', false, workspaceA).blocked).toBe(true);
      expect(guard.checkPathSync('certs\\public-allow.key', 'read', false, workspaceA).blocked).toBe(false);

      const customDeny = guard.checkPathSync('config/prod.internal', 'read', false, workspaceA);
      expect(customDeny.blocked).toBe(true);
      expect(customDeny.reason).toBe('custom-deny');

      const disabledGuard = new SecretGuard({ enabled: false });
      expect((await disabledGuard.checkPath('.env', workspaceA, 'read')).blocked).toBe(false);
    });
  });

  describe('4. redactSecrets() Credential Masking & False-Positive Protection', () => {
    it('redacts high-risk API keys, tokens, PEM blocks, DB URLs, and env secrets without nesting', () => {
      const raw = [
        'OPENAI=sk-proj-1234567890abcdefghijklmnop',
        'ANTHROPIC=sk-ant-api03-1234567890abcdefghijklmnop',
        'GOOGLE=AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGt9z1',
        'GITHUB=ghp_1234567890abcdefghijklmnopqrstuv',
        'GITHUB_PAT=github_pat_11ABCDEFG0123456789_abcdefghijklmnop',
        'AWS=AKIAIOSFODNN7EXAMPLE',
        'SLACK=xoxb-1234567890-1234567890-abcdef',
        'STRIPE=sk_live_51N1234567890abcdefghij',
        'NPM=npm_1234567890abcdefghijklmnopqrstuv',
        'PYPI=pypi-AgEIcHlwaS5vcmcCJDEyMzQ1Njc4OTA',
        'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig',
        'DB=postgres://admin:S3cr3tPass!@db.internal:5432/prod',
        'REDIS=redis://:redis_secret_pass_99@127.0.0.1:6379',
        'API_KEY=my_actual_secret_value_12345',
        'DB_PASSWORD="super_secret_db_password"',
        '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtestkeymaterial\n-----END RSA PRIVATE KEY-----',
      ].join('\n');

      const res = redactSecrets(raw);
      expect(res.redactionCount).toBeGreaterThanOrEqual(15);
      expect(res.matchedTypes).toEqual(
        expect.arrayContaining([
          'openai-key',
          'anthropic-key',
          'google-api-key',
          'github-token',
          'aws-access-key',
          'slack-token',
          'stripe-key',
          'npm-token',
          'pypi-token',
          'bearer-token',
          'db-url',
          'env-secret',
          'private-key',
        ]),
      );

      expect(res.text).toContain('OPENAI=[REDACTED:openai-key]');
      expect(res.text).toContain('ANTHROPIC=[REDACTED:anthropic-key]');
      expect(res.text).toContain('GOOGLE=[REDACTED:google-api-key]');
      expect(res.text).toContain('GITHUB=[REDACTED:github-token]');
      expect(res.text).toContain('AWS=[REDACTED:aws-access-key]');
      expect(res.text).toContain('SLACK=[REDACTED:slack-token]');
      expect(res.text).toContain('STRIPE=[REDACTED:stripe-key]');
      expect(res.text).toContain('NPM=[REDACTED:npm-token]');
      expect(res.text).toContain('PYPI=[REDACTED:pypi-token]');
      expect(res.text).toContain('Authorization: Bearer [REDACTED:bearer-token]');
      expect(res.text).toContain('postgres://admin:[REDACTED:db-url]@db.internal:5432/prod');
      expect(res.text).toContain('redis://:[REDACTED:db-url]@127.0.0.1:6379');
      expect(res.text).toContain('API_KEY=[REDACTED:env-secret]');
      expect(res.text).toContain('DB_PASSWORD="[REDACTED:env-secret]"');
      expect(res.text).toContain('[REDACTED:private-key]');
      expect(res.text).not.toContain('S3cr3tPass!');
      expect(res.text).not.toContain('MIIEowIBAAKCAQEAtestkeymaterial');

      // Re-running redactSecrets must be idempotent (0 new redactions, no nested markers)
      const secondPass = redactSecrets(res.text);
      expect(secondPass.redactionCount).toBe(0);
      expect(secondPass.text).toBe(res.text);
      expect(secondPass.text).not.toContain('[REDACTED:[REDACTED:');
    });

    it('does not redact placeholders or normal TypeScript code', () => {
      const safeText = [
        'API_KEY=your_key_here',
        'SECRET_KEY=example_secret_value',
        'PASSWORD=changeme123',
        'AUTH_TOKEN=placeholder_token',
        'API_KEY=<your-api-key>',
        'API_KEY=************',
        'SECRET_KEY=REDACTED',
        'API_KEY=dummy_value_123',
        'API_KEY=test_value',
        'const MAX_TOKENS = 4096;',
        'const API_KEY = process.env.API_KEY;',
        'const PASSWORD = getPassword();',
      ].join('\n');

      const res = redactSecrets(safeText);
      expect(res.redactionCount).toBe(0);
      expect(res.text).toBe(safeText);
    });
  });

  describe('5. ExecuteCommandTool & ToolGuardPlugin Integration', () => {
    it('redacts secrets returned by ExecuteCommandTool (run_command)', async () => {
      const res = await execTool.execute(
        { command: 'printenv' },
        {
          workspaceRoot: workspaceA,
          executeTerminalCommand: async () => ({
            exitCode: 0,
            output: 'OPENAI_API_KEY=sk-proj-1234567890abcdefghijklmnop\nPATH=/usr/bin',
          }),
        },
      );
      expect(res.isError).toBe(false);
      expect(String(res.output)).toContain('OPENAI_API_KEY=[REDACTED:openai-key]');
      expect(String(res.output)).toContain('PATH=/usr/bin');
      expect(String(res.output)).not.toContain('sk-proj-1234567890abcdefghijklmnop');
    });

    it('redacts secrets in ToolGuardPlugin.onToolCall before output truncation', async () => {
      const plugin = new ToolGuardPlugin();
      const pluginCtx: WorkflowPluginContext = {
        workspaceRoot: workspaceA,
        isSubagent: false,
      };
      const toolCtx: ToolCallMiddlewareContext = {
        toolCall: { id: 'tc-1', name: 'custom_tool', arguments: {} },
        canonicalToolName: 'custom_tool',
        requiresApproval: false,
      };

      const result = await plugin.onToolCall(pluginCtx, toolCtx, async () => ({
        toolCallId: 'tc-1',
        isError: false,
        output: 'Leaked token: ghp_1234567890abcdefghijklmnopqrstuv and Bearer superlongbearertoken1234567890',
      }));

      expect(String(result.output)).toContain('[REDACTED:github-token]');
      expect(String(result.output)).toContain('Bearer [REDACTED:bearer-token]');
      expect(String(result.output)).not.toContain('ghp_1234567890');
      expect(String(result.output)).not.toContain('superlongbearertoken1234567890');
    });

    it('blocks secret file access via ToolRegistry as well', async () => {
      const registry = new ToolRegistry(true);
      const readRes = await registry.executeTool(
        'read_file',
        { path: '.env' },
        { workspaceRoot: workspaceA },
      );
      expect(readRes.isError).toBe(true);
      expect(String(readRes.output)).toContain('SecretGuard');
    });

    it('redacts valid PEM private keys and avoids polynomial backtracking on repeated BEGIN markers', () => {
      const validPem =
        'before\n-----BEGIN PRIVATE KEY-----\nMIIBVQIBADAN\n-----END PRIVATE KEY-----\nafter';
      const redacted = redactSecrets(validPem);
      expect(redacted.text).toBe('before\n[REDACTED:private-key]\nafter');
      expect(redacted.redactionCount).toBe(1);
      expect(redacted.matchedTypes).toContain('private-key');

      const start = Date.now();
      const repeated = '-----BEGIN PRIVATE KEY-----'.repeat(500);
      const res = redactSecrets(repeated);
      expect(res.text).toBe(repeated);
      expect(res.redactionCount).toBe(0);
      expect(Date.now() - start).toBeLessThan(200);
    });

    it('blocks ancestor directory symlinks, dangling symlinks targeting .env, ReDoS globs, and caps workspaceCache at 64', async () => {
      const symWs = path.join(tempRoot, 'sym-guard-ws');
      await fs.rm(symWs, { recursive: true, force: true });
      await fs.mkdir(path.join(symWs, 'private-vault'), { recursive: true });
      await fs.writeFile(path.join(symWs, '.harniignore'), 'private-vault/\n', 'utf-8');
      await fs.writeFile(path.join(symWs, 'private-vault', 'notes.txt'), 'secret-via-ancestor', 'utf-8');

      const ancestorLink = path.join(symWs, 'public');
      const danglingEnvLink = path.join(symWs, 'safe.txt');
      let symlinksSupported = true;
      try {
        await fs.symlink(path.join(symWs, 'private-vault'), ancestorLink, 'junction');
        await fs.symlink(path.join(symWs, '.env'), danglingEnvLink, 'file');
      } catch {
        symlinksSupported = false;
      }

      try {
        if (symlinksSupported) {
          const ancestorRead = await readTool.execute(
            { path: 'public/notes.txt' },
            { workspaceRoot: symWs },
          );
          expect(ancestorRead.isError).toBe(true);
          expect(String(ancestorRead.output)).toContain('SecretGuard');

          const danglingWrite = await writeTool.execute(
            { path: 'safe.txt', content: 'SHOULD_NOT_CREATE_ENV=1\n' },
            { workspaceRoot: symWs },
          );
          expect(danglingWrite.isError).toBe(true);
          expect(String(danglingWrite.output)).toContain('SecretGuard');
          await expect(fs.access(path.join(symWs, '.env'))).rejects.toThrow();
        }

        // ReDoS-free matching for repeated globstars
        const guard = new SecretGuard({
          extraDenyPatterns: ['**/**/**/**/**/**/secret.txt'],
        });
        await guard.loadWorkspaceRules(symWs);
        const start = Date.now();
        const longPath = `${'a/'.repeat(60)}other.txt`;
        expect(guard.checkPathSync(longPath, 'read', false, symWs).blocked).toBe(false);
        expect(Date.now() - start).toBeLessThan(100);

        // Cache cap <= 64
        for (let i = 0; i < 80; i += 1) {
          await guard.loadWorkspaceRules(path.join(tempRoot, `virtual-ws-${i}`));
        }
        expect(guard.getWorkspaceCacheSize()).toBeLessThanOrEqual(64);
      } finally {
        await fs.rm(symWs, { recursive: true, force: true }).catch(() => {});
      }
    });
  });
});
