import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import {
  stripHarniInternalSecretsEnv,
  stripSensitiveChildEnv,
} from '@harni/agent-core';

const MIN_TERMINAL_DIM = 1;
const MAX_TERMINAL_DIM = 500;

function clampTerminalDimension(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(MAX_TERMINAL_DIM, Math.max(MIN_TERMINAL_DIM, Math.floor(value)));
}

interface NodePtyProcess {
  pid?: number;
  onData(listener: (data: string) => void): void;
  onExit(listener: () => void): void;
  write(data: string): void;
  resize?(cols: number, rows: number): void;
  kill(): void;
}

interface NodePtyModule {
  spawn(
    file: string,
    args: string[],
    options: {
      name: string;
      cols: number;
      rows: number;
      cwd: string;
      env: Record<string, string>;
      useConpty?: boolean;
    },
  ): NodePtyProcess;
}

export type PtyProcessHandle = NodePtyProcess | ChildProcessWithoutNullStreams;

let nodePty: NodePtyModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  nodePty = require('node-pty') as NodePtyModule;
} catch {
  nodePty = null;
}

export interface PTYOptions {
  workspaceRoot: string;
  shell?: string;
  cols?: number;
  rows?: number;
  maxSessions?: number;
}

export interface PTYSessionOptions {
  terminalId?: string;
  workspaceRoot?: string;
  shell?: string;
  cols?: number;
  rows?: number;
}

export interface PTYSessionInfo {
  id: string;
  workspaceRoot: string;
  shell: string;
  cols: number;
  rows: number;
  isNodePty: boolean;
  createdAt: number;
}

export interface PTYSession {
  id: string;
  workspaceRoot: string;
  shell: string;
  cols: number;
  rows: number;
  isNodePty: boolean;
  proc: PtyProcessHandle | null;
  createdAt: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  close(): void;
}

export class PTYService {
  private defaultWorkspaceRoot: string;
  private defaultShell: string;
  private defaultCols: number;
  private defaultRows: number;
  private readonly maxSessions: number;

  private sessions = new Map<string, PTYSession>();
  private globalDataListeners = new Set<(data: string, terminalId: string) => void>();
  private sessionDataListeners = new Map<string, Set<(data: string) => void>>();

  constructor(options: PTYOptions) {
    this.defaultWorkspaceRoot = path.resolve(options.workspaceRoot);
    this.defaultCols = options.cols ?? 80;
    this.defaultRows = options.rows ?? 24;
    this.maxSessions = options.maxSessions ?? 16;

    const isWindows = process.platform === 'win32';
    if (options.shell) {
      this.defaultShell = options.shell;
    } else if (isWindows) {
      this.defaultShell = 'powershell.exe';
    } else {
      this.defaultShell = process.env.SHELL || '/bin/bash';
    }
  }

  /**
   * Resolve appropriate shell for the platform
   */
  private resolveShell(shell?: string): string {
    if (shell) return shell;
    const isWindows = process.platform === 'win32';
    return isWindows ? 'powershell.exe' : (process.env.SHELL || '/bin/bash');
  }

  /**
   * Emit data from a specific session to both global and session-specific listeners
   */
  private emitSessionData(terminalId: string, data: string): void {
    for (const listener of this.globalDataListeners) {
      try {
        listener(data, terminalId);
      } catch (err) {
        console.error(`[PTY] Error in global data listener:`, err);
      }
    }

    const listeners = this.sessionDataListeners.get(terminalId);
    if (listeners) {
      for (const listener of listeners) {
        try {
          listener(data);
        } catch (err) {
          console.error(`[PTY] Error in session data listener for ${terminalId}:`, err);
        }
      }
    }
  }

  /**
   * Internal session process factory
   */
  private spawnSessionProcess(
    terminalId: string,
    workspaceRoot: string,
    shell: string,
    cols: number,
    rows: number,
  ): { proc: PtyProcessHandle; isNodePty: boolean } {
    if (nodePty) {
      try {
        const proc = nodePty.spawn(shell, [], {
          name: 'xterm-color',
          cols,
          rows,
          cwd: workspaceRoot,
          env: stripHarniInternalSecretsEnv(process.env),
          useConpty: false,
        });

        proc.onData((data: string) => {
          this.emitSessionData(terminalId, data);
        });

        proc.onExit(() => {
          if (this.sessions.get(terminalId)?.proc === proc) {
            this.sessions.delete(terminalId);
          }
        });

        return { proc, isNodePty: true };
      } catch {
        // Fallback to child_process.spawn
      }
    }

    const isWindows = process.platform === 'win32';
    const shellArgs = isWindows ? ['-NoLogo', '-NoExit'] : ['-i'];

    const child = spawn(shell, shellArgs, {
      cwd: workspaceRoot,
      env: { ...stripHarniInternalSecretsEnv(process.env), TERM: 'xterm-256color' },
    });
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');

    child.stdin?.on('error', () => {
      // Ignore async EPIPE if fallback shell exits before input flush
    });

    child.stdout.on('data', (chunk: Buffer) => {
      const text = stdoutDecoder.write(chunk);
      if (text) this.emitSessionData(terminalId, text);
    });
    child.stdout.on('end', () => {
      const tail = stdoutDecoder.end();
      if (tail) this.emitSessionData(terminalId, tail);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = stderrDecoder.write(chunk);
      if (text) this.emitSessionData(terminalId, text);
    });
    child.stderr.on('end', () => {
      const tail = stderrDecoder.end();
      if (tail) this.emitSessionData(terminalId, tail);
    });

    child.on('error', (err) => {
      console.error(`[PTY] Failed to spawn fallback shell '${shell}':`, err);
      if (this.sessions.get(terminalId)?.proc === child) {
        this.sessions.delete(terminalId);
      }
    });

    child.on('close', () => {
      if (this.sessions.get(terminalId)?.proc === child) {
        this.sessions.delete(terminalId);
      }
    });

    return { proc: child, isNodePty: false };
  }

  /**
   * Create or replace an interactive PTY session
   */
  public createSession(
    terminalId: string = 'default',
    options: Partial<PTYSessionOptions> = {},
  ): PTYSession {
    if (!this.sessions.has(terminalId) && this.sessions.size >= this.maxSessions) {
      throw new Error(`Maximum concurrent terminal sessions reached (${this.maxSessions})`);
    }
    if (this.sessions.has(terminalId)) {
      this.closeSession(terminalId);
    }

    const workspaceRoot = options.workspaceRoot
      ? path.resolve(options.workspaceRoot)
      : this.defaultWorkspaceRoot;
    const shell = this.resolveShell(options.shell || this.defaultShell);
    const cols = clampTerminalDimension(options.cols, this.defaultCols);
    const rows = clampTerminalDimension(options.rows, this.defaultRows);

    const { proc, isNodePty } = this.spawnSessionProcess(
      terminalId,
      workspaceRoot,
      shell,
      cols,
      rows,
    );

    const isWindows = process.platform === 'win32';
    const session: PTYSession = {
      id: terminalId,
      workspaceRoot,
      shell,
      cols,
      rows,
      isNodePty,
      proc,
      createdAt: Date.now(),
      write: (data: string) => {
        if (!session.proc) return;
        if (session.isNodePty && 'write' in session.proc) {
          try {
            session.proc.write(data);
          } catch {
            // ignore write error on closing PTY
          }
        } else if ('stdin' in session.proc && session.proc.stdin) {
          if (!session.proc.stdin.writable || session.proc.stdin.destroyed) {
            return;
          }
          const formatted = isWindows && data.endsWith('\r') && !data.endsWith('\r\n') ? data + '\n' : data;
          try {
            session.proc.stdin.write(formatted);
          } catch {
            // ignore write error on closing fallback shell
          }
        }
      },
      resize: (newCols: number, newRows: number) => {
        const safeCols = clampTerminalDimension(newCols, session.cols);
        const safeRows = clampTerminalDimension(newRows, session.rows);
        session.cols = safeCols;
        session.rows = safeRows;
        if (session.isNodePty && session.proc && 'resize' in session.proc && session.proc.resize) {
          try {
            session.proc.resize(safeCols, safeRows);
          } catch {}
        }
      },
      close: () => {
        if (session.proc) {
          const proc = session.proc;
          session.proc = null;
          const pid = 'pid' in proc && typeof proc.pid === 'number' ? proc.pid : undefined;
          if (process.platform === 'win32' && pid && pid > 0) {
            try {
              const killer = spawn('taskkill', ['/pid', String(pid), '/f', '/t'], {
                stdio: 'ignore',
                windowsHide: true,
              });
              killer.on('error', () => {
                try {
                  proc.kill();
                } catch {}
              });
            } catch {
              try {
                proc.kill();
              } catch {}
            }
          } else {
            try {
              proc.kill();
            } catch {}
          }
        }
        this.sessions.delete(terminalId);
        this.sessionDataListeners.delete(terminalId);
      },
    };

    this.sessions.set(terminalId, session);
    return session;
  }

  /**
   * Get an existing session or create a new one if not found
   */
  public getOrCreateSession(
    terminalId: string = 'default',
    options?: Partial<PTYSessionOptions>,
  ): PTYSession {
    const existing = this.sessions.get(terminalId);
    if (existing && existing.proc) {
      return existing;
    }
    return this.createSession(terminalId, options);
  }

  /**
   * Get session by ID
   */
  public getSession(terminalId: string): PTYSession | undefined {
    return this.sessions.get(terminalId);
  }

  /**
   * Check if session exists and is active
   */
  public hasSession(terminalId: string): boolean {
    return this.sessions.has(terminalId);
  }

  /**
   * Close a specific session
   */
  public closeSession(terminalId: string): boolean {
    const session = this.sessions.get(terminalId);
    if (session) {
      session.close();
      return true;
    }
    return false;
  }

  /**
   * List metadata of all active PTY sessions
   */
  public listSessions(): PTYSessionInfo[] {
    const list: PTYSessionInfo[] = [];
    for (const session of this.sessions.values()) {
      list.push({
        id: session.id,
        workspaceRoot: session.workspaceRoot,
        shell: session.shell,
        cols: session.cols,
        rows: session.rows,
        isNodePty: session.isNodePty,
        createdAt: session.createdAt,
      });
    }
    return list;
  }

  /**
   * Write data to a specific terminal session (defaults to 'default')
   */
  public write(data: string, terminalId: string = 'default'): void {
    const session = this.getOrCreateSession(terminalId);
    session.write(data);
  }

  /**
   * Resize a specific terminal session (defaults to 'default')
   */
  public resize(cols: number, rows: number, terminalId: string = 'default'): void {
    const session = this.getOrCreateSession(terminalId);
    session.resize(cols, rows);
  }

  /**
   * Listen to data across all sessions
   */
  public onData(listener: (data: string, terminalId: string) => void): () => void {
    this.globalDataListeners.add(listener);
    return () => {
      this.globalDataListeners.delete(listener);
    };
  }

  /**
   * Listen to data for a specific session
   */
  public onSessionData(terminalId: string, listener: (data: string) => void): () => void {
    let listeners = this.sessionDataListeners.get(terminalId);
    if (!listeners) {
      listeners = new Set<(data: string) => void>();
      this.sessionDataListeners.set(terminalId, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners?.delete(listener);
      if (listeners && listeners.size === 0) {
        this.sessionDataListeners.delete(terminalId);
      }
    };
  }

  /**
   * Execute an isolated non-interactive command for Agent Tool Execution.
   * Completely separated from interactive Xterm PTY sessions to prevent stream collision.
   */
  public async executeCommand(
    command: string,
    cwd?: string,
    onData?: (data: string) => void,
    timeoutMs: number = 300000,
    maxTotalTimeoutMs?: number,
  ): Promise<{ exitCode: number; output: string }> {
    const MAX_OUTPUT_BYTES = 5 * 1024 * 1024;
    const hardTimeoutMs =
      typeof maxTotalTimeoutMs === 'number' && maxTotalTimeoutMs > 0
        ? maxTotalTimeoutMs
        : Math.max(timeoutMs * 3, 180_000);
    const isWindows = process.platform === 'win32';
    const shell = isWindows ? 'powershell.exe' : '/bin/bash';
    const shellArgs = isWindows
      ? ['-NoProfile', '-NonInteractive', '-Command', command]
      : ['-c', command];
    const workingDir = cwd || this.defaultWorkspaceRoot;

    return new Promise<{ exitCode: number; output: string }>((resolve) => {
      let isSettled = false;
      let fullOutput = '';
      let isTruncated = false;
      let timeoutTimer: NodeJS.Timeout | null = null;
      let hardTimeoutTimer: NodeJS.Timeout | null = null;

      const stdoutDecoder = new StringDecoder('utf8');
      const stderrDecoder = new StringDecoder('utf8');

      const child = spawn(shell, shellArgs, {
        cwd: workingDir,
        env: {
          ...stripSensitiveChildEnv(process.env),
          TERM: 'dumb',
          PAGER: 'cat',
          GIT_PAGER: 'cat',
          CI: 'true',
          FORCE_COLOR: '0',
          NO_COLOR: '1',
        },
      });

      // Close stdin immediately so command never hangs waiting for interactive keyboard input
      child.stdin?.on('error', () => {
        // Ignore async EPIPE
      });
      try {
        child.stdin?.end();
      } catch {}

      const cleanupTimers = () => {
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        if (hardTimeoutTimer) {
          clearTimeout(hardTimeoutTimer);
          hardTimeoutTimer = null;
        }
      };

      const killChild = () => {
        try {
          if (isWindows && child.pid) {
            // Kill entire process tree on Windows
            const killer = spawn('taskkill', ['/pid', String(child.pid), '/f', '/t'], {
              stdio: 'ignore',
              windowsHide: true,
            });
            killer.on('error', () => {
              try {
                child.kill();
              } catch {}
            });
          } else {
            child.kill('SIGKILL');
          }
        } catch {}
      };

      const appendOutput = (text: string) => {
        if (isTruncated) return;
        const remaining = MAX_OUTPUT_BYTES - fullOutput.length;
        if (remaining <= 0) {
          isTruncated = true;
          return;
        }
        if (text.length > remaining) {
          const slice = text.slice(0, remaining);
          fullOutput += slice;
          isTruncated = true;
          onData?.(slice);
        } else {
          fullOutput += text;
          onData?.(text);
        }
      };

      const getTruncationSuffix = () =>
        isTruncated ? '\n⚠️ [輸出截斷] 指令輸出超過 5MB 上限，後續內容已省略。' : '';

      const resetTimeout = () => {
        if (isSettled) return;
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
        }
        timeoutTimer = setTimeout(() => {
          if (!isSettled) {
            isSettled = true;
            cleanupTimers();
            killChild();
            resolve({
              exitCode: 124,
              output:
                fullOutput +
                getTruncationSuffix() +
                `\n⚠️ [逾時警告] 指令超過 ${timeoutMs / 1000} 秒無輸出或執行逾時，已被系統安全中止。`,
            });
          }
        }, timeoutMs);
      };

      resetTimeout();

      hardTimeoutTimer = setTimeout(() => {
        if (!isSettled) {
          isSettled = true;
          cleanupTimers();
          killChild();
          resolve({
            exitCode: 124,
            output:
              fullOutput +
              getTruncationSuffix() +
              `\n⚠️ [逾時警告] 指令總執行時間超過 ${hardTimeoutMs / 1000} 秒上限，已被系統強制中止。`,
          });
        }
      }, hardTimeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        resetTimeout();
        const text = stdoutDecoder.write(chunk);
        if (text) appendOutput(text);
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        resetTimeout();
        const text = stderrDecoder.write(chunk);
        if (text) appendOutput(text);
      });

      child.on('close', (code) => {
        if (!isSettled) {
          isSettled = true;
          cleanupTimers();
          const tailOut = stdoutDecoder.end();
          if (tailOut) appendOutput(tailOut);
          const tailErr = stderrDecoder.end();
          if (tailErr) appendOutput(tailErr);
          resolve({
            exitCode: code ?? 0,
            output: fullOutput ? fullOutput + getTruncationSuffix() : '(指令執行完成，無終端輸出)',
          });
        }
      });

      child.on('error', (err) => {
        if (!isSettled) {
          isSettled = true;
          cleanupTimers();
          resolve({
            exitCode: 1,
            output: `指令啟動失敗: ${err.message}`,
          });
        }
      });
    });
  }

  public getWorkspaceRoot(): string {
    return this.defaultWorkspaceRoot;
  }

  public setWorkspaceRoot(newRoot: string, terminalId?: string): void {
    const resolved = path.resolve(newRoot);
    if (terminalId) {
      const session = this.sessions.get(terminalId);
      if (session && session.workspaceRoot !== resolved) {
        this.closeSession(terminalId);
        this.createSession(terminalId, { workspaceRoot: resolved });
      }
    } else {
      if (this.defaultWorkspaceRoot !== resolved) {
        this.defaultWorkspaceRoot = resolved;
        this.close();
      }
    }
  }

  /**
   * Close all active PTY sessions
   */
  public close(): void {
    for (const session of this.sessions.values()) {
      try {
        session.close();
      } catch {}
    }
    this.sessions.clear();
    this.sessionDataListeners.clear();
  }
}
