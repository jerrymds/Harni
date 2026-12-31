import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  SchedulerService,
  getNextCronRunAt,
  isValidIanaTimezone,
  parseCronExpression,
} from '../src/index.js';

describe('Automation SchedulerService enhancements', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('validates IANA timezones and computes timezone-aware next cron occurrence', () => {
    expect(isValidIanaTimezone('Asia/Taipei')).toBe(true);
    expect(isValidIanaTimezone('UTC')).toBe(true);
    expect(isValidIanaTimezone('America/New_York')).toBe(true);
    expect(isValidIanaTimezone('Invalid/Not_A_Zone')).toBe(false);

    const parsed = parseCronExpression('0 9 * * *');
    // 2026-06-01 00:30:00 UTC === 2026-06-01 08:30:00 Asia/Taipei (+08:00)
    const afterUtc = Date.UTC(2026, 5, 1, 0, 30, 0);
    const nextTaipei = getNextCronRunAt(parsed, afterUtc, 'Asia/Taipei');
    // Expected: 2026-06-01 09:00:00 Asia/Taipei === 2026-06-01 01:00:00 UTC
    expect(nextTaipei).toBe(Date.UTC(2026, 5, 1, 1, 0, 0));

    const nextUtc = getNextCronRunAt(parsed, afterUtc, 'UTC');
    expect(nextUtc).toBe(Date.UTC(2026, 5, 1, 9, 0, 0));

    expect(() => getNextCronRunAt(parsed, afterUtc, 'Mars/Olympus')).toThrow(/Invalid IANA timezone/);
  });

  it('applies bounded jitter without drifting subsequent nominal schedule', () => {
    vi.useFakeTimers();
    const baseTime = Date.UTC(2026, 5, 1, 0, 59, 0);
    vi.setSystemTime(baseTime);

    const scheduler = new SchedulerService();
    const triggered: Array<{ scheduledFor?: number; iteration: number }> = [];
    scheduler.on('schedule:triggered', (e) => triggered.push(e));

    const info = scheduler.createCron({
      id: 'auto_jitter_test',
      sessionId: '__automation__:auto_jitter_test',
      cronExpression: '0 * * * *',
      timezone: 'UTC',
      prompt: 'Check status',
      jitterMs: 10_000,
      jitterFn: () => 5_000,
      maxIterations: 3,
      isDaemon: true,
    });

    const expectedNominal1 = Date.UTC(2026, 5, 1, 1, 0, 0);
    expect(info.scheduledFor).toBe(expectedNominal1);
    expect(info.nextRunAt).toBe(expectedNominal1 + 5_000);

    vi.advanceTimersByTime(65_000);
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.scheduledFor).toBe(expectedNominal1);

    const afterFirst = scheduler.listSchedules().find((s) => s.id === 'auto_jitter_test');
    const expectedNominal2 = Date.UTC(2026, 5, 1, 2, 0, 0);
    expect(afterFirst?.scheduledFor).toBe(expectedNominal2);
    expect(afterFirst?.nextRunAt).toBe(expectedNominal2 + 5_000);

    scheduler.dispose();
  });

  it('handles missedTriggerPolicy skip vs catch_up_once (fires at most once)', () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 5, 1, 12, 0, 0);
    vi.setSystemTime(now);

    const scheduler = new SchedulerService();
    const missed: Array<{ action: string; policy: string }> = [];
    const triggered: Array<{ trigger?: string }> = [];
    scheduler.on('schedule:missed', (e) => missed.push(e));
    scheduler.on('schedule:triggered', (e) => triggered.push(e));

    // Skip policy
    scheduler.createCron({
      id: 'auto_skip_missed',
      sessionId: '__automation__:auto_skip_missed',
      cronExpression: '0 * * * *',
      timezone: 'UTC',
      prompt: 'Skip missed run',
      missedTriggerPolicy: 'skip',
      expectedNextRunAt: now - 3 * 3_600_000,
    });
    expect(missed).toHaveLength(1);
    expect(missed[0]).toMatchObject({ policy: 'skip', action: 'skipped' });
    expect(triggered).toHaveLength(0);

    // Catch-up once policy
    scheduler.createCron({
      id: 'auto_catchup_missed',
      sessionId: '__automation__:auto_catchup_missed',
      cronExpression: '0 * * * *',
      timezone: 'UTC',
      prompt: 'Catch up once',
      missedTriggerPolicy: 'catch_up_once',
      expectedNextRunAt: now - 5 * 3_600_000,
    });
    expect(missed).toHaveLength(2);
    expect(missed[1]).toMatchObject({ policy: 'catch_up_once', action: 'catch_up_once' });
    expect(triggered).toHaveLength(1);
    expect(triggered[0]?.trigger).toBe('catch_up');

    scheduler.dispose();
  });

  it('enforces overlapPolicy skip, queue, and parallel maxParallelRuns', () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 5, 1, 12, 0, 30);
    vi.setSystemTime(now);

    const scheduler = new SchedulerService();
    const triggered: Array<{ scheduleId: string; iteration: number }> = [];
    const skipped: Array<{ scheduleId: string; reason: string }> = [];
    const queued: Array<{ scheduleId: string; queueDepth: number }> = [];

    scheduler.on('schedule:triggered', (e) => triggered.push(e));
    scheduler.on('schedule:skipped', (e) => skipped.push(e));
    scheduler.on('schedule:queued', (e) => queued.push(e));

    // 1. skip overlap
    scheduler.createCron({
      id: 'auto_overlap_skip',
      sessionId: '__automation__:auto_overlap_skip',
      cronExpression: '* * * * *',
      timezone: 'UTC',
      prompt: 'Skip overlap',
      overlapPolicy: 'skip',
      maxIterations: 5,
    });
    scheduler.markRunStarted('auto_overlap_skip', 'run_1');
    vi.advanceTimersByTime(60_000);
    expect(skipped.some((s) => s.scheduleId === 'auto_overlap_skip' && s.reason === 'overlap_skip')).toBe(true);
    expect(triggered.filter((t) => t.scheduleId === 'auto_overlap_skip')).toHaveLength(0);
    scheduler.markRunFinished('auto_overlap_skip', 'run_1');

    // 2. queue overlap
    scheduler.createCron({
      id: 'auto_overlap_queue',
      sessionId: '__automation__:auto_overlap_queue',
      cronExpression: '* * * * *',
      timezone: 'UTC',
      prompt: 'Queue overlap',
      overlapPolicy: 'queue',
      maxIterations: 5,
    });
    scheduler.markRunStarted('auto_overlap_queue', 'run_q1');
    vi.advanceTimersByTime(60_000);
    expect(queued.some((q) => q.scheduleId === 'auto_overlap_queue' && q.queueDepth === 1)).toBe(true);
    expect(triggered.filter((t) => t.scheduleId === 'auto_overlap_queue')).toHaveLength(0);
    scheduler.markRunFinished('auto_overlap_queue', 'run_q1');
    expect(triggered.filter((t) => t.scheduleId === 'auto_overlap_queue')).toHaveLength(1);

    // 3. parallel overlap capped by maxParallelRuns = 2
    scheduler.createCron({
      id: 'auto_overlap_parallel',
      sessionId: '__automation__:auto_overlap_parallel',
      cronExpression: '* * * * *',
      timezone: 'UTC',
      prompt: 'Parallel overlap',
      overlapPolicy: 'parallel',
      maxParallelRuns: 2,
      maxIterations: 5,
    });
    scheduler.markRunStarted('auto_overlap_parallel', 'run_p1');
    vi.advanceTimersByTime(60_000);
    expect(triggered.filter((t) => t.scheduleId === 'auto_overlap_parallel')).toHaveLength(1);
    scheduler.markRunStarted('auto_overlap_parallel', 'run_p2');
    vi.advanceTimersByTime(60_000);
    expect(
      skipped.some((s) => s.scheduleId === 'auto_overlap_parallel' && s.reason === 'parallel_limit_reached'),
    ).toBe(true);

    scheduler.dispose();
  });

  it('enforces initialIterations / maxIterations and expiresAt', () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 5, 1, 12, 0, 0);
    vi.setSystemTime(now);

    const scheduler = new SchedulerService();
    const expired: Array<{ scheduleId: string }> = [];
    const cancelled: Array<{ scheduleId: string; reason?: string }> = [];
    scheduler.on('schedule:expired', (e) => expired.push(e));
    scheduler.on('schedule:cancelled', (e) => cancelled.push(e));

    expect(() =>
      scheduler.createCron({
        id: 'auto_already_done',
        sessionId: '__automation__:auto_already_done',
        cronExpression: '* * * * *',
        prompt: 'Already maxed',
        initialIterations: 3,
        maxIterations: 3,
      }),
    ).toThrow(/maxIterations/);

    expect(() =>
      scheduler.createCron({
        id: 'auto_already_expired',
        sessionId: '__automation__:auto_already_expired',
        cronExpression: '* * * * *',
        prompt: 'Already expired',
        expiresAt: now - 1000,
      }),
    ).toThrow(/expired/);

    scheduler.createCron({
      id: 'auto_expires_soon',
      sessionId: '__automation__:auto_expires_soon',
      cronExpression: '0 * * * *',
      timezone: 'UTC',
      prompt: 'Expires before next tick',
      expiresAt: now + 30_000,
    });
    vi.advanceTimersByTime(35_000);
    expect(expired.some((e) => e.scheduleId === 'auto_expires_soon')).toBe(true);
    expect(cancelled.some((c) => c.scheduleId === 'auto_expires_soon' && c.reason === 'Expired')).toBe(true);
    expect(scheduler.listSchedules()).toHaveLength(0);

    scheduler.dispose();
  });
});
