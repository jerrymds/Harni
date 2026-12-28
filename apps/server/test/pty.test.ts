import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { PTYService } from '../src/services/ptyService.js';

describe('Multi-Session PTY Management & Concurrency Isolation', () => {
  const tempDir = path.resolve('temp_server_test_pty');

  beforeAll(async () => {
    await fs.mkdir(tempDir, { recursive: true });
  });

  afterAll(async () => {
    await new Promise((r) => setTimeout(r, 200));
    await fs
      .rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      .catch(() => {});
  });

  it('manages multiple PTY sessions with isolated I/O and dimensions', async () => {
    const multiPty = new PTYService({ workspaceRoot: tempDir });
    try {
      const s1 = multiPty.createSession('session_term_1', { cols: 100, rows: 30 });
      const s2 = multiPty.createSession('session_term_2', { cols: 120, rows: 40 });

      expect(multiPty.hasSession('session_term_1')).toBe(true);
      expect(multiPty.hasSession('session_term_2')).toBe(true);
      expect(multiPty.listSessions().length).toBe(2);

      multiPty.resize(110, 35, 'session_term_1');
      expect(s1.cols).toBe(110);
      expect(s1.rows).toBe(35);
      expect(s2.cols).toBe(120);
      expect(s2.rows).toBe(40);

      // Session output isolation
      let s1Output = '';
      let s2Output = '';
      const unsub1 = multiPty.onSessionData('session_term_1', (d) => { s1Output += d; });
      const unsub2 = multiPty.onSessionData('session_term_2', (d) => { s2Output += d; });

      multiPty.write('echo pty_session_one_unique\r\n', 'session_term_1');
      multiPty.write('echo pty_session_two_unique\r\n', 'session_term_2');

      const startWait = Date.now();
      while (
        Date.now() - startWait < 3000 &&
        (!s1Output.includes('pty_session_one_unique') || !s2Output.includes('pty_session_two_unique'))
      ) {
        await new Promise((r) => setTimeout(r, 100));
      }

      expect(s1Output).toContain('pty_session_one_unique');
      expect(s1Output).not.toContain('pty_session_two_unique');
      expect(s2Output).toContain('pty_session_two_unique');
      expect(s2Output).not.toContain('pty_session_one_unique');

      unsub1();
      unsub2();

      const closed = multiPty.closeSession('session_term_1');
      expect(closed).toBe(true);
      expect(multiPty.hasSession('session_term_1')).toBe(false);
      expect(multiPty.hasSession('session_term_2')).toBe(true);
      expect(multiPty.listSessions().length).toBe(1);
    } finally {
      multiPty.close();
    }
  });

  it('isolates executeCommand from interactive PTY sessions', async () => {
    const multiPty = new PTYService({ workspaceRoot: tempDir });
    try {
      let interactivePtyDataAfterAgent = '';
      const unsubGlobal = multiPty.onData((data) => {
        interactivePtyDataAfterAgent += data;
      });

      const agentResult = await multiPty.executeCommand('echo agent_isolated_execution_token_999');
      await new Promise((r) => setTimeout(r, 300));

      expect(agentResult.exitCode).toBe(0);
      expect(agentResult.output).toContain('agent_isolated_execution_token_999');
      expect(interactivePtyDataAfterAgent).not.toContain('agent_isolated_execution_token_999');

      unsubGlobal();
    } finally {
      multiPty.close();
    }
  });

  it('enforces maxSessions limit for new IDs while allowing replacement', () => {
    const cappedPty = new PTYService({ workspaceRoot: tempDir, maxSessions: 2 });
    try {
      const first = cappedPty.createSession('cap_1');
      cappedPty.createSession('cap_2');

      expect(() => cappedPty.createSession('cap_3')).toThrow(
        /Maximum concurrent terminal sessions reached \(2\)/,
      );

      // Replacing an existing session ID at capacity should succeed
      const replaced = cappedPty.createSession('cap_1');
      expect(replaced).not.toBe(first);
      expect(cappedPty.hasSession('cap_1')).toBe(true);
      expect(cappedPty.listSessions().length).toBe(2);
    } finally {
      cappedPty.close();
    }
  });

  it('prevents old process exit from deleting a newly replaced session (race protection)', async () => {
    const racePty = new PTYService({ workspaceRoot: tempDir });
    try {
      const s1 = racePty.createSession('race_term');
      const oldProc = s1.proc;

      // Replace session with a new process under the same terminalId
      const s2 = racePty.createSession('race_term');
      expect(s2.proc).not.toBe(oldProc);

      // Wait briefly for the killed old process's close/exit event to fire asynchronously
      await new Promise((r) => setTimeout(r, 300));

      expect(racePty.hasSession('race_term')).toBe(true);
      expect(racePty.getSession('race_term')).toBe(s2);
    } finally {
      racePty.close();
    }
  });

  it('enforces hard total timeout on executeCommand even with continuous output', async () => {
    const pty = new PTYService({ workspaceRoot: tempDir });
    const cmd =
      process.platform === 'win32'
        ? '1..50 | ForEach-Object { Write-Output "tick_$_"; Start-Sleep -Milliseconds 100 }'
        : 'for i in $(seq 1 50); do echo "tick_$i"; sleep 0.1; done';

    const result = await pty.executeCommand(cmd, tempDir, undefined, 1500, 2500);
    expect(result.exitCode).toBe(124);
    expect(result.output).toContain('總執行時間超過');
    expect(result.output).toContain('tick_1');
  }, 15000);

  it('caps executeCommand output at 5MB and marks truncation', async () => {
    const pty = new PTYService({ workspaceRoot: tempDir });
    const cmd =
      process.platform === 'win32'
        ? `$chunk = 'A' * 65536; 1..90 | ForEach-Object { [Console]::Out.Write($chunk) }`
        : `node -e "const c = 'A'.repeat(65536); for (let i = 0; i < 90; i++) process.stdout.write(c);"`;

    const result = await pty.executeCommand(cmd, tempDir, undefined, 15000, 30000);
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain('輸出截斷');
    expect(result.output.length).toBeLessThan(5 * 1024 * 1024 + 200);
  }, 20000);

  it('strips Harni internal secrets from interactive PTY env and clamps invalid cols/rows', async () => {
    const prevAuth = process.env.AUTH_TOKEN;
    const prevMaster = process.env.APP_MASTER_KEY;
    const prevRegular = process.env.HARNI_TEST_NON_SECRET;
    process.env.AUTH_TOKEN = 'secret-auth-token';
    process.env.APP_MASTER_KEY = 'secret-master-key';
    process.env.HARNI_TEST_NON_SECRET = 'visible-marker-123';

    const pty = new PTYService({ workspaceRoot: tempDir });
    try {
      const s = pty.createSession('clamped_term', { cols: -10, rows: 9999 });
      expect(s.cols).toBe(1);
      expect(s.rows).toBe(500);
      s.resize(0, 800);
      expect(s.cols).toBe(1);
      expect(s.rows).toBe(500);
      // Restore normal width before running command output checks so PSReadLine does not wrap at 1 col
      s.resize(120, 30);

      let out = '';
      const unsub = pty.onSessionData('clamped_term', (d) => {
        out += d;
      });
      const checkCmd =
        process.platform === 'win32'
          ? 'Write-Output "A=$($env:AUTH_TOKEN)|M=$($env:APP_MASTER_KEY)|R=$($env:HARNI_TEST_NON_SECRET)"\r\n'
          : 'echo "A=$AUTH_TOKEN|M=$APP_MASTER_KEY|R=$HARNI_TEST_NON_SECRET"\n';
      pty.write(checkCmd, 'clamped_term');

      const start = Date.now();
      while (Date.now() - start < 4000 && !out.includes('R=visible-marker-123')) {
        await new Promise((r) => setTimeout(r, 100));
      }
      unsub();
      expect(out).toContain('A=|M=|R=visible-marker-123');
      expect(out).not.toContain('secret-auth-token');
      expect(out).not.toContain('secret-master-key');
    } finally {
      pty.close();
      if (prevAuth === undefined) delete process.env.AUTH_TOKEN;
      else process.env.AUTH_TOKEN = prevAuth;
      if (prevMaster === undefined) delete process.env.APP_MASTER_KEY;
      else process.env.APP_MASTER_KEY = prevMaster;
      if (prevRegular === undefined) delete process.env.HARNI_TEST_NON_SECRET;
      else process.env.HARNI_TEST_NON_SECRET = prevRegular;
    }
  });
});
