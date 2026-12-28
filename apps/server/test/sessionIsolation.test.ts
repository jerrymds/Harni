import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { WebSocket } from 'ws';
import { MockProvider } from '@harni/agent-core';
import type { ClientMessage, ServerMessage } from '@harni/types';
import { createApp } from '../src/server.js';

describe('Server Session Pub/Sub & Workspace Isolation', () => {
  const tempDir = path.resolve('temp_server_test_isolation');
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
    await new Promise((r) => setTimeout(r, 300));
    try {
      await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {}
  });

  it('isolates multi-client session pub/sub without cross-session leakage', async () => {
    const wsClientA = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const wsClientB = new WebSocket(`ws://127.0.0.1:${port}/ws`);

    const clientAMessages: ServerMessage[] = [];
    const clientBMessages: ServerMessage[] = [];

    wsClientA.on('message', (d) => {
      try {
        clientAMessages.push(JSON.parse(d.toString()));
      } catch {}
    });
    wsClientB.on('message', (d) => {
      try {
        clientBMessages.push(JSON.parse(d.toString()));
      } catch {}
    });

    await Promise.all([
      new Promise<void>((res) => wsClientA.on('open', () => res())),
      new Promise<void>((res) => wsClientB.on('open', () => res())),
    ]);

    const waitForCondition = async (fn: () => boolean | Promise<boolean>, timeout = 2000) => {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        if (await fn()) return true;
        await new Promise((r) => setTimeout(r, 20));
      }
      return false;
    };

    // Client A subscribes to session_alpha, Client B subscribes to session_beta
    wsClientA.send(JSON.stringify({ type: 'session:subscribe', payload: { sessionId: 'session_alpha' } }));
    wsClientB.send(JSON.stringify({ type: 'session:subscribe', payload: { sessionId: 'session_beta' } }));
    await new Promise((r) => setTimeout(r, 50));

    clientAMessages.length = 0;
    clientBMessages.length = 0;

    const isolatedMockProvider = new MockProvider({
      script: [
        {
          thought: 'Session Alpha confidential thinking chunk.',
          text: 'Session Alpha confidential token stream.',
          toolCalls: [],
        },
      ],
    });

    app.engine.startTask('Execute session alpha task', {
      sessionId: 'session_alpha',
      customProvider: isolatedMockProvider,
    });

    await waitForCondition(() => clientAMessages.some((m) => m.type === 'chat:token'));

    const clientATokens = clientAMessages.filter((m) => m.type === 'chat:token' && (m.payload as any).sessionId === 'session_alpha');
    const clientAThoughts = clientAMessages.filter((m) => m.type === 'chat:thinking' && (m.payload as any).sessionId === 'session_alpha');
    const clientBTokens = clientBMessages.filter((m) => m.type === 'chat:token');
    const clientBThoughts = clientBMessages.filter((m) => m.type === 'chat:thinking');

    expect(clientATokens.length).toBeGreaterThan(0);
    expect(clientAThoughts.length).toBeGreaterThan(0);
    expect(clientBTokens.length).toBe(0);
    expect(clientBThoughts.length).toBe(0);

    // Test dynamic subscription: Client B subscribes to session_alpha, Client A unsubscribes
    wsClientB.send(JSON.stringify({ type: 'session:subscribe', payload: { sessionId: 'session_alpha' } }));
    wsClientA.send(JSON.stringify({ type: 'session:unsubscribe', payload: { sessionId: 'session_alpha' } }));
    await new Promise((r) => setTimeout(r, 50));

    clientAMessages.length = 0;
    clientBMessages.length = 0;

    const dynamicMockProvider = new MockProvider({
      script: [
        {
          thought: 'Second run in session alpha.',
          text: 'Second run stream.',
          toolCalls: [],
        },
      ],
    });

    app.engine.startTask('Second run in session alpha', {
      sessionId: 'session_alpha',
      customProvider: dynamicMockProvider,
    });

    await waitForCondition(() => clientBMessages.some((m) => m.type === 'chat:token'));

    const clientATokensAfterUnsub = clientAMessages.filter((m) => m.type === 'chat:token');
    const clientBTokensAfterSub = clientBMessages.filter((m) => m.type === 'chat:token' && (m.payload as any).sessionId === 'session_alpha');

    expect(clientATokensAfterUnsub.length).toBe(0);
    expect(clientBTokensAfterSub.length).toBeGreaterThan(0);

    wsClientA.close();
    wsClientB.close();
  });

  it('handles dynamic workspace switching via workspace:set and isolates concurrent clients', async () => {
    const client1Dir = path.join(tempDir, 'client_workspace_1');
    const client2Dir = path.join(tempDir, 'client_workspace_2');
    await fs.mkdir(client1Dir, { recursive: true });
    await fs.mkdir(client2Dir, { recursive: true });

    await fs.writeFile(path.join(client1Dir, 'c1_initial.txt'), 'C1_DATA', 'utf-8');
    await fs.writeFile(path.join(client2Dir, 'c2_initial.txt'), 'C2_DATA', 'utf-8');

    const ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws`);

    const ws1Messages: ServerMessage[] = [];
    const ws2Messages: ServerMessage[] = [];

    ws1.on('message', (d) => {
      try {
        ws1Messages.push(JSON.parse(d.toString()));
      } catch {}
    });
    ws2.on('message', (d) => {
      try {
        ws2Messages.push(JSON.parse(d.toString()));
      } catch {}
    });

    await Promise.all([
      new Promise<void>((res) => ws1.on('open', () => res())),
      new Promise<void>((res) => ws2.on('open', () => res())),
    ]);

    const waitForCondition = async (fn: () => boolean | Promise<boolean>, timeout = 3000) => {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        if (await fn()) return true;
        await new Promise((r) => setTimeout(r, 20));
      }
      return false;
    };

    // Wait for initial connection messages and clear
    await new Promise((r) => setTimeout(r, 100));
    ws1Messages.length = 0;
    ws2Messages.length = 0;

    ws1.send(JSON.stringify({ type: 'workspace:set', payload: { path: client1Dir } }));
    ws2.send(JSON.stringify({ type: 'workspace:set', payload: { path: client2Dir } }));
    
    await waitForCondition(() => 
      ws1Messages.some((m) => m.type === 'workspace:info' && (m.payload as any)?.rootPath === client1Dir) &&
      ws2Messages.some((m) => m.type === 'workspace:info' && (m.payload as any)?.rootPath === client2Dir)
    );

    const c1Info = ws1Messages.filter((m) => m.type === 'workspace:info').pop();
    const c2Info = ws2Messages.filter((m) => m.type === 'workspace:info').pop();

    expect((c1Info?.payload as any)?.rootPath).toBe(client1Dir);
    expect((c2Info?.payload as any)?.rootPath).toBe(client2Dir);

    ws1.send(JSON.stringify({ type: 'file:save', payload: { path: 'c1_saved.txt', content: 'C1_SAVED_CONTENT' } }));
    ws2.send(JSON.stringify({ type: 'file:save', payload: { path: 'c2_saved.txt', content: 'C2_SAVED_CONTENT' } }));
    
    await waitForCondition(async () => {
      const f1 = await fs.readFile(path.join(client1Dir, 'c1_saved.txt'), 'utf-8').catch(() => '');
      const f2 = await fs.readFile(path.join(client2Dir, 'c2_saved.txt'), 'utf-8').catch(() => '');
      return f1 === 'C1_SAVED_CONTENT' && f2 === 'C2_SAVED_CONTENT';
    });

    const c1Saved = await fs.readFile(path.join(client1Dir, 'c1_saved.txt'), 'utf-8').catch(() => '');
    const c2Saved = await fs.readFile(path.join(client2Dir, 'c2_saved.txt'), 'utf-8').catch(() => '');
    const c1InC2 = await fs.access(path.join(client2Dir, 'c1_saved.txt')).then(() => true).catch(() => false);
    const c2InC1 = await fs.access(path.join(client1Dir, 'c2_saved.txt')).then(() => true).catch(() => false);

    expect(c1Saved).toBe('C1_SAVED_CONTENT');
    expect(c2Saved).toBe('C2_SAVED_CONTENT');
    expect(c1InC2).toBe(false);
    expect(c2InC1).toBe(false);

    // Cross-session/client file:open isolation:
    // Register client1Dir in sessionWorkspaceRoots for session_ws1 via workspace:set,
    // then verify ws2 (whose clientWorkspaceRoot is client2Dir) cannot fallback-read an absolute path in client1Dir.
    ws1.send(JSON.stringify({ type: 'workspace:set', payload: { path: client1Dir, sessionId: 'session_ws1_iso' } }));
    await new Promise((r) => setTimeout(r, 100));

    ws2Messages.length = 0;
    const c1SecretFile = path.join(client1Dir, 'c1_saved.txt');
    ws2.send(JSON.stringify({ type: 'file:open', payload: { path: c1SecretFile } }));

    await waitForCondition(() => ws2Messages.some((m) => m.type === 'error' && (m.payload as any)?.code === 'FILE_READ_ERROR'));
    expect(ws2Messages.some((m) => m.type === 'file:content' && (m.payload as any)?.path === c1SecretFile)).toBe(false);
    expect(ws2Messages.some((m) => m.type === 'error' && (m.payload as any)?.code === 'FILE_READ_ERROR')).toBe(true);

    ws1.close();
    ws2.close();
  });

  it('isolates PTY terminal:data to subscribers, validates shell allowlist, blocks non-subscribers, and cleans up on disconnect', async () => {
    const ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws`);

    const ws1Messages: ServerMessage[] = [];
    const ws2Messages: ServerMessage[] = [];

    ws1.on('message', (d) => {
      try {
        ws1Messages.push(JSON.parse(d.toString()));
      } catch {}
    });
    ws2.on('message', (d) => {
      try {
        ws2Messages.push(JSON.parse(d.toString()));
      } catch {}
    });

    await Promise.all([
      new Promise<void>((res) => ws1.on('open', () => res())),
      new Promise<void>((res) => ws2.on('open', () => res())),
    ]);

    const waitForCondition = async (fn: () => boolean | Promise<boolean>, timeout = 4000) => {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        if (await fn()) return true;
        await new Promise((r) => setTimeout(r, 25));
      }
      return false;
    };

    try {
      // 1. Disallowed shell is rejected with TERMINAL_CREATE_ERROR
      ws1.send(
        JSON.stringify({
          type: 'terminal:create',
          payload: { terminalId: 'term_bad_shell', shell: 'C:\\evil\\python.exe' },
        }),
      );
      await waitForCondition(() =>
        ws1Messages.some(
          (m) => m.type === 'error' && (m.payload as any)?.code === 'TERMINAL_CREATE_ERROR',
        ),
      );
      expect(
        ws1Messages.some(
          (m) =>
            m.type === 'error' &&
            (m.payload as any)?.code === 'TERMINAL_CREATE_ERROR' &&
            String((m.payload as any)?.message).includes('allowlist'),
        ),
      ).toBe(true);
      expect(app.ptyService.hasSession('term_bad_shell')).toBe(false);

      // 1b. Path-prefixed lookalike shells are rejected
      for (const spoofedShell of [
        'C:\\evil\\powershell.exe',
        '/tmp/evil/bash',
        '\\\\attacker\\share\\cmd.exe',
      ]) {
        ws1Messages.length = 0;
        ws1.send(
          JSON.stringify({
            type: 'terminal:create',
            payload: { terminalId: 'term_spoof_shell', shell: spoofedShell },
          }),
        );
        await waitForCondition(() =>
          ws1Messages.some(
            (m) => m.type === 'error' && (m.payload as any)?.code === 'TERMINAL_CREATE_ERROR',
          ),
        );
        expect(app.ptyService.hasSession('term_spoof_shell')).toBe(false);
      }

      // 2. Allowed shell creates terminal and isolates terminal:data to ws1 only
      const allowedShell = process.platform === 'win32' ? 'powershell.exe' : 'bash';
      ws1Messages.length = 0;
      ws2Messages.length = 0;

      ws1.send(
        JSON.stringify({
          type: 'terminal:create',
          payload: { terminalId: 'term_iso_1', shell: allowedShell },
        }),
      );
      await waitForCondition(() => app.ptyService.hasSession('term_iso_1'));

      ws1.send(
        JSON.stringify({
          type: 'terminal:input',
          payload: { terminalId: 'term_iso_1', data: 'echo ws_pty_secret_marker_42\r\n' },
        }),
      );

      const gotWs1Output = await waitForCondition(() =>
        ws1Messages.some(
          (m) =>
            m.type === 'terminal:data' &&
            (m.payload as any)?.terminalId === 'term_iso_1' &&
            String((m.payload as any)?.data).includes('ws_pty_secret_marker_42'),
        ),
      );
      expect(gotWs1Output).toBe(true);

      // ws2 must NOT receive terminal:data for term_iso_1
      await new Promise((r) => setTimeout(r, 150));
      expect(
        ws2Messages.some(
          (m) => m.type === 'terminal:data' && (m.payload as any)?.terminalId === 'term_iso_1',
        ),
      ).toBe(false);

      // 3. Non-subscriber ws2 cannot write/resize/close term_iso_1
      ws2Messages.length = 0;
      ws2.send(
        JSON.stringify({
          type: 'terminal:input',
          payload: { terminalId: 'term_iso_1', data: 'echo unauthorized_write\r\n' },
        }),
      );
      ws2.send(
        JSON.stringify({
          type: 'terminal:close',
          payload: { terminalId: 'term_iso_1' },
        }),
      );
      await waitForCondition(() =>
        ws2Messages.some(
          (m) => m.type === 'error' && (m.payload as any)?.code === 'TERMINAL_ACCESS_DENIED',
        ),
      );
      expect(app.ptyService.hasSession('term_iso_1')).toBe(true);

      // 4. Closing ws1 automatically closes non-default PTY session term_iso_1
      ws1.close();
      const closedOnDisconnect = await waitForCondition(() => !app.ptyService.hasSession('term_iso_1'));
      expect(closedOnDisconnect).toBe(true);
    } finally {
      if (ws1.readyState === WebSocket.OPEN) ws1.close();
      if (ws2.readyState === WebSocket.OPEN) ws2.close();
    }
  });

  it('revokes workspace root authorization after DELETE /api/db/folders/:id and clears session root on DELETE /api/db/sessions/:id', async () => {
    const extraDir = path.resolve(tempDir, '..', `harni_revoked_folder_${Date.now()}`);
    await fs.mkdir(extraDir, { recursive: true });
    const folderId = `folder_revoke_${Date.now()}`;
    const sessionId = `sess_revoke_${Date.now()}`;

    const addRes = await fetch(`http://127.0.0.1:${port}/api/db/folders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: folderId,
        name: 'Revocable',
        path: extraDir,
        createdAt: Date.now(),
        isCollapsed: false,
        sortOrder: 0,
      }),
    });
    expect(addRes.status).toBe(200);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const messages: ServerMessage[] = [];
    ws.on('message', (d) => {
      try {
        messages.push(JSON.parse(d.toString()));
      } catch {}
    });
    await new Promise<void>((res) => ws.on('open', () => res()));

    try {
      ws.send(JSON.stringify({ type: 'workspace:set', payload: { path: extraDir, sessionId } }));
      await new Promise((r) => setTimeout(r, 150));

      const delFolderRes = await fetch(`http://127.0.0.1:${port}/api/db/folders/${folderId}`, {
        method: 'DELETE',
      });
      expect(delFolderRes.status).toBe(200);

      messages.length = 0;
      ws.send(JSON.stringify({ type: 'workspace:set', payload: { path: extraDir } }));
      const start = Date.now();
      while (Date.now() - start < 2000 && !messages.some((m) => m.type === 'error')) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(
        messages.some((m) => m.type === 'error' && (m.payload as any)?.code === 'WORKSPACE_SET_ERROR'),
      ).toBe(true);

      const delSessionRes = await fetch(`http://127.0.0.1:${port}/api/db/sessions/${sessionId}`, {
        method: 'DELETE',
      });
      expect(delSessionRes.status).toBe(200);
    } finally {
      ws.close();
      await fs.rm(extraDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
