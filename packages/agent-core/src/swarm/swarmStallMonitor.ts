import type { SubagentManager } from '../subagents/subagentManager.js';
import type { SwarmBoardService } from './swarmBoardService.js';

export interface SwarmStallPayload {
  sessionId: string;
  idleMs: number;
  headSeq: number;
  message: string;
  timestamp: number;
}

export interface SwarmStallMonitorOptions {
  boardService: SwarmBoardService;
  subagentManager: SubagentManager;
  idleTimeoutMs?: number;
  onStall?: (payload: SwarmStallPayload) => void;
}

const DEFAULT_IDLE_TIMEOUT_MS = 120_000;

export class SwarmStallMonitor {
  private readonly boardService: SwarmBoardService;
  private readonly subagentManager: SubagentManager;
  private readonly idleTimeoutMs: number;
  private readonly onStall?: (payload: SwarmStallPayload) => void;

  private timers = new Map<string, NodeJS.Timeout>();
  private lastActivityAt = new Map<string, number>();
  private disarmedSessions = new Set<string>();
  private disposed = false;

  constructor(options: SwarmStallMonitorOptions) {
    this.boardService = options.boardService;
    this.subagentManager = options.subagentManager;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.onStall = options.onStall;
  }

  public rearm(sessionId: string): void {
    if (this.disposed || !sessionId) return;
    this.disarmedSessions.delete(sessionId);
    this.recordActivity(sessionId);
  }

  public recordActivity(sessionId: string): void {
    if (this.disposed || !sessionId) return;
    if (this.disarmedSessions.has(sessionId)) return;

    this.clearTimer(sessionId);
    this.lastActivityAt.set(sessionId, Date.now());

    const timer = setTimeout(() => {
      this.timers.delete(sessionId);
      this.checkAndReportStall(sessionId);
    }, this.idleTimeoutMs);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    this.timers.set(sessionId, timer);
  }

  public disarm(sessionId: string): void {
    if (!sessionId) return;
    this.disarmedSessions.add(sessionId);
    this.clearTimer(sessionId);
  }

  public clearSession(sessionId: string): void {
    if (!sessionId) return;
    this.clearTimer(sessionId);
    this.lastActivityAt.delete(sessionId);
    this.disarmedSessions.delete(sessionId);
  }

  public clearAll(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.lastActivityAt.clear();
    this.disarmedSessions.clear();
  }

  private clearTimer(sessionId: string): void {
    const existing = this.timers.get(sessionId);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(sessionId);
    }
  }

  private hasActiveWorkers(sessionId: string): boolean {
    const board = this.boardService.getBoardState(sessionId);
    const activeStatuses = new Set(['pending', 'running', 'waiting_for_input']);
    if (board.members.some((m) => activeStatuses.has(m.status))) {
      return true;
    }
    const instances = this.subagentManager.getInstancesBySession(sessionId);
    return instances.some((inst) => activeStatuses.has(inst.status));
  }

  private checkAndReportStall(sessionId: string): void {
    if (this.disposed || this.disarmedSessions.has(sessionId)) return;

    const board = this.boardService.getBoardState(sessionId);
    if (board.stallMonitorEnabled === false) return;
    if (board.members.length === 0) return;
    if (this.hasActiveWorkers(sessionId)) return;

    const now = Date.now();
    const lastAt = this.lastActivityAt.get(sessionId) ?? now - this.idleTimeoutMs;
    const idleMs = Math.max(0, now - lastAt);
    const idleSec = Math.max(1, Math.round(idleMs / 1000));
    const headSeq = board.headSeq;
    const recentRef = headSeq > 0 ? `#${headSeq}` : '#0';
    const message = `[stall] Swarm appears stalled after ${idleSec}s with no active workers (@coordinator please review recent ${recentRef} or post [done] to conclude).`;

    this.onStall?.({
      sessionId,
      idleMs,
      headSeq,
      message,
      timestamp: now,
    });

    this.boardService.postMessage({
      sessionId,
      sender: 'stall-monitor',
      content: message,
      channel: 'main',
      kind: 'stall',
    });
  }

  public dispose(): void {
    this.disposed = true;
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.lastActivityAt.clear();
    this.disarmedSessions.clear();
  }
}
