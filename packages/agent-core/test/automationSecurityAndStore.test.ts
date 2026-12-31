import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DEFAULT_AUTOMATION_BUDGET,
  DEFAULT_AUTOMATION_MAX_ITERATIONS,
  AutomationToolGuardSession,
  SqliteAutomationStore,
  createStrictAutomationSecretGuard,
  validateNarrowGrant,
} from '../src/index.js';

describe('SqliteAutomationStore & AutomationPermissionGuard security redlines', () => {
  let tempDir = '';
  let store: SqliteAutomationStore;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harni-auto-sec-'));
    store = new SqliteAutomationStore({
      dbPath: path.join(tempDir, 'test.db'),
      globalExportPath: path.join(tempDir, 'global-automations.json'),
    });
  });

  afterEach(async () => {
    store.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('persists defaults (enabled=false, required budget & maxIterations) and exports workspace/global JSON', async () => {
    const ws = store.create({
      name: '每日 PR 檢查',
      prompt: 'Inspect open PRs and output a concise risk report.',
      cronExpression: '0 9 * * 1-5',
      timezone: 'Asia/Taipei',
      scope: 'workspace',
      workspaceRoot: tempDir,
    });

    expect(ws.enabled).toBe(false);
    expect(ws.pausedReason).toBe('created_paused');
    expect(ws.budget).toEqual(DEFAULT_AUTOMATION_BUDGET);
    expect(ws.maxIterations).toBe(DEFAULT_AUTOMATION_MAX_ITERATIONS);
    expect(ws.worktreeIsolation).toBe(false);

    const writeAuto = store.create({
      name: 'Weekly Docs Update',
      prompt: 'Update docs changelog',
      cronExpression: '0 10 * * 1',
      timezone: 'UTC',
      scope: 'global',
      workspaceRoot: tempDir,
      executionKind: 'write',
    });
    expect(writeAuto.enabled).toBe(false);
    expect(writeAuto.worktreeIsolation).toBe(true);

    // Check auto-exported JSON files
    const wsJsonPath = path.join(tempDir, '.harni', 'automations.json');
    const wsJson = JSON.parse(await fs.readFile(wsJsonPath, 'utf-8'));
    expect(wsJson.schemaVersion).toBe(1);
    expect(wsJson.scope).toBe('workspace');
    expect(wsJson.automations).toHaveLength(1);
    expect(wsJson.automations[0].name).toBe('每日 PR 檢查');

    const globalJson = JSON.parse(await fs.readFile(path.join(tempDir, 'global-automations.json'), 'utf-8'));
    expect(globalJson.schemaVersion).toBe(1);
    expect(globalJson.scope).toBe('global');
    expect(globalJson.automations).toHaveLength(1);

    // Import always imports paused
    const imported = store.importFromJson(wsJson, { overrideWorkspaceRoot: tempDir });
    expect(imported).toHaveLength(1);
    expect(imported[0]?.enabled).toBe(false);
  });

  it('rejects unsafe/wildcard/chaining/secret narrow grants', () => {
    expect(validateNarrowGrant({ kind: 'tool', toolName: '*' }).ok).toBe(false);
    expect(validateNarrowGrant({ kind: 'command', toolName: 'run_command', commandPattern: 'git *' }).ok).toBe(false);
    expect(validateNarrowGrant({ kind: 'command', toolName: 'run_command', commandPattern: 'git status && rm -rf /' }).ok).toBe(false);
    expect(validateNarrowGrant({ kind: 'command', toolName: 'run_command', commandPattern: 'bash' }).ok).toBe(false);
    expect(validateNarrowGrant({ kind: 'command', toolName: 'run_command', commandPattern: 'cat .env' }).ok).toBe(false);
    expect(validateNarrowGrant({ kind: 'command', toolName: 'run_command', commandPattern: 'gh auth token' }).ok).toBe(false);
    expect(validateNarrowGrant({ kind: 'tool', toolName: 'read_file', pathPattern: '.env' }).ok).toBe(false);
    expect(validateNarrowGrant({ kind: 'tool', toolName: 'ask_question' }).ok).toBe(false);

    const validCmd = validateNarrowGrant({
      kind: 'command',
      toolName: 'run_command',
      commandPattern: 'git status',
    });
    expect(validCmd.ok).toBe(true);
  });

  it('strictly blocks secret reads even when .harniignore contains !.env override', async () => {
    await fs.writeFile(path.join(tempDir, '.harniignore'), '!.env\n', 'utf-8');
    await fs.writeFile(path.join(tempDir, '.env'), 'API_KEY=secretvalue123\n', 'utf-8');

    const strictSecret = createStrictAutomationSecretGuard();
    const check = await strictSecret.checkPath('.env', tempDir, 'read');
    expect(check.blocked).toBe(true);
    expect(check.reason).toBe('default-secret');

    const guard = new AutomationToolGuardSession({
      mode: 'trial',
      executionKind: 'write',
      permissionGrants: [],
      fileScope: { writablePaths: ['reports/**'] },
      secretGuard: strictSecret,
    });

    // Secret file read blocked even in trial mode
    const envRead = await guard.evaluate(
      { id: 'c1', name: 'read_file', arguments: { path: '.env' } },
      'read_file',
      tempDir,
    );
    expect(envRead.allowed).toBe(false);

    // Shell command reading .env or dumping env blocked even in trial mode
    const envCat = await guard.evaluate(
      { id: 'c2', name: 'run_command', arguments: { command: 'cat .env' } },
      'run_command',
      tempDir,
    );
    expect(envCat.allowed).toBe(false);

    const envDump = await guard.evaluate(
      { id: 'c3', name: 'run_command', arguments: { command: 'printenv' } },
      'run_command',
      tempDir,
    );
    expect(envDump.allowed).toBe(false);

    // ask_question always blocked
    const askBlocked = await guard.evaluate(
      { id: 'c4', name: 'ask_question', arguments: { question: 'Proceed?' } },
      'ask_question',
      tempDir,
    );
    expect(askBlocked.allowed).toBe(false);

    // FileScopeGuard blocks write outside reports/**
    const outOfScopeWrite = await guard.evaluate(
      { id: 'c5', name: 'write_file', arguments: { path: 'src/hack.ts', content: 'x' } },
      'write_file',
      tempDir,
    );
    expect(outOfScopeWrite.allowed).toBe(false);

    // Verify all violations recorded & secret suggestions marked nonGrantable
    expect(guard.violations.map((v) => v.reason)).toEqual([
      'secret_denied',
      'secret_denied',
      'secret_denied',
      'interactive_blocked',
      'file_scope_denied',
    ]);
    expect(guard.getObservedSuggestions().every((s) => s.nonGrantable === true)).toBe(true);
  });

  it('strict mode only allows approved narrow grants and blocks everything else without popups', async () => {
    const approvedCmd = validateNarrowGrant({
      kind: 'command',
      toolName: 'run_command',
      commandPattern: 'git status',
    });
    const approvedRead = validateNarrowGrant({
      kind: 'tool',
      toolName: 'read_file',
    });
    if (!approvedCmd.ok || !approvedRead.ok) throw new Error('Expected valid grants');

    const guard = new AutomationToolGuardSession({
      mode: 'strict',
      executionKind: 'readonly',
      permissionGrants: [approvedCmd.grant, approvedRead.grant],
    });

    const ok1 = await guard.evaluate(
      { id: '1', name: 'run_command', arguments: { command: 'git status --short' } },
      'run_command',
      tempDir,
    );
    expect(ok1.allowed).toBe(true);

    const ok2 = await guard.evaluate(
      { id: '2', name: 'read_file', arguments: { path: 'package.json' } },
      'read_file',
      tempDir,
    );
    expect(ok2.allowed).toBe(true);

    // Disallowed command (not granted)
    const denyCmd = await guard.evaluate(
      { id: '3', name: 'run_command', arguments: { command: 'git push --force' } },
      'run_command',
      tempDir,
    );
    expect(denyCmd.allowed).toBe(false);

    // Disallowed git -c config flag smuggling
    const denyFlag = await guard.evaluate(
      { id: '4', name: 'run_command', arguments: { command: 'git -c core.pager=sh status' } },
      'run_command',
      tempDir,
    );
    expect(denyFlag.allowed).toBe(false);

    // Disallowed write in readonly automation
    const denyWrite = await guard.evaluate(
      { id: '5', name: 'write_file', arguments: { path: 'README.md', content: 'hi' } },
      'write_file',
      tempDir,
    );
    expect(denyWrite.allowed).toBe(false);

    expect(guard.violations).toHaveLength(3);
  });
});
