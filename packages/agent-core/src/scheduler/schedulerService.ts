import { EventEmitter } from 'node:events';
import type {
  AutomationMissedTriggerPolicy,
  AutomationOverlapPolicy,
  ScheduleInfo,
} from '@harni/types';

export type { ScheduleInfo, ScheduleKind } from '@harni/types';

export interface CreateTimerParams {
  sessionId: string;
  durationSeconds: number;
  prompt: string;
  timerCondition?: string;
}

export interface CreateCronParams {
  id?: string;
  sessionId: string;
  cronExpression: string;
  prompt: string;
  timezone?: string;
  jitterMs?: number;
  jitterFn?: (maxMs: number) => number;
  missedTriggerPolicy?: AutomationMissedTriggerPolicy;
  overlapPolicy?: AutomationOverlapPolicy;
  maxParallelRuns?: number;
  expiresAt?: number;
  initialIterations?: number;
  expectedNextRunAt?: number;
  maxIterations?: number;
  isDaemon?: boolean;
}

interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
}

interface QueuedCronTrigger {
  scheduledFor: number;
  trigger: 'schedule' | 'catch_up';
}

interface InternalScheduleEntry extends ScheduleInfo {
  timerHandle?: ReturnType<typeof setTimeout>;
  parsedCron?: ParsedCron;
  jitterFn?: (maxMs: number) => number;
  activeRunIds: Set<string>;
  queuedTriggers: QueuedCronTrigger[];
}

const MAX_TIMEOUT_MS = 2_147_483_647; // 32-bit signed int max for setTimeout
const MAX_DURATION_SECONDS = 31_536_000; // 365 days
const MAX_QUEUED_TRIGGERS = 10;
const STRICT_INT_REGEX = /^\d+$/;

const DATE_TIME_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function isValidIanaTimezone(timezone: string): boolean {
  const trimmed = timezone.trim();
  if (!trimmed) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

function getZonedFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = DATE_TIME_FORMATTER_CACHE.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      weekday: 'short',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23',
    });
    if (DATE_TIME_FORMATTER_CACHE.size >= 64) {
      const oldestKey = DATE_TIME_FORMATTER_CACHE.keys().next().value;
      if (oldestKey !== undefined) {
        DATE_TIME_FORMATTER_CACHE.delete(oldestKey);
      }
    }
    DATE_TIME_FORMATTER_CACHE.set(timezone, formatter);
  }
  return formatter;
}

interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  dow: number;
  hour: number;
  minute: number;
}

function getZonedDateParts(ms: number, timezone: string): ZonedDateParts {
  const parts = getZonedFormatter(timezone).formatToParts(new Date(ms));
  let year = 0;
  let month = 1;
  let day = 1;
  let dow = 0;
  let hour = 0;
  let minute = 0;

  for (const part of parts) {
    if (part.type === 'year') year = Number.parseInt(part.value, 10);
    else if (part.type === 'month') month = Number.parseInt(part.value, 10);
    else if (part.type === 'day') day = Number.parseInt(part.value, 10);
    else if (part.type === 'weekday') dow = WEEKDAY_INDEX[part.value] ?? 0;
    else if (part.type === 'hour') {
      const parsedHour = Number.parseInt(part.value, 10);
      hour = parsedHour === 24 ? 0 : parsedHour;
    } else if (part.type === 'minute') minute = Number.parseInt(part.value, 10);
  }

  return { year, month, day, dow, hour, minute };
}

function parseCronField(field: string, min: number, max: number): Set<number> {
  const result = new Set<number>();
  const parts = field.split(',');

  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) {
      throw new Error(`Invalid cron field: '${field}'`);
    }

    const slashSegments = trimmed.split('/');
    if (slashSegments.length > 2) {
      throw new Error(`Invalid cron step syntax: '${trimmed}'`);
    }
    const [rangePart, stepPart] = slashSegments;

    let step = 1;
    if (stepPart !== undefined) {
      if (!STRICT_INT_REGEX.test(stepPart)) {
        throw new Error(`Invalid cron step value: '${stepPart}'`);
      }
      step = Number.parseInt(stepPart, 10);
      if (!Number.isInteger(step) || step <= 0) {
        throw new Error(`Invalid cron step value: '${stepPart}'`);
      }
    }

    let start: number;
    let end: number;

    if (rangePart === '*') {
      start = min;
      end = max;
    } else if (rangePart.includes('-')) {
      const rangeSegments = rangePart.split('-');
      if (rangeSegments.length !== 2) {
        throw new Error(`Invalid cron range: '${rangePart}'`);
      }
      const [sStr, eStr] = rangeSegments;
      if (!STRICT_INT_REGEX.test(sStr) || !STRICT_INT_REGEX.test(eStr)) {
        throw new Error(`Invalid cron range: '${rangePart}'`);
      }
      start = Number.parseInt(sStr, 10);
      end = Number.parseInt(eStr, 10);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
        throw new Error(`Cron range out of bounds [${min}-${max}]: '${rangePart}'`);
      }
    } else {
      if (!STRICT_INT_REGEX.test(rangePart)) {
        throw new Error(`Invalid cron value: '${rangePart}'`);
      }
      const single = Number.parseInt(rangePart, 10);
      if (!Number.isInteger(single) || single < min || single > max) {
        throw new Error(`Cron value out of bounds [${min}-${max}]: '${rangePart}'`);
      }
      if (stepPart !== undefined) {
        start = single;
        end = max;
      } else {
        result.add(single);
        continue;
      }
    }

    for (let v = start; v <= end; v += step) {
      result.add(v);
    }
  }

  if (result.size === 0) {
    throw new Error(`Cron field produced no values: '${field}'`);
  }
  return result;
}

export function parseCronExpression(expr: string): ParsedCron {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`Expected 5-field cron expression (min hour dom mon dow), got ${fields.length}: '${expr}'`);
  }

  const minutes = parseCronField(fields[0], 0, 59);
  const hours = parseCronField(fields[1], 0, 23);
  const daysOfMonth = parseCronField(fields[2], 1, 31);
  const months = parseCronField(fields[3], 1, 12);
  const rawDow = parseCronField(fields[4], 0, 7);
  const daysOfWeek = new Set<number>();
  for (const d of rawDow) {
    daysOfWeek.add(d === 7 ? 0 : d);
  }

  return { minutes, hours, daysOfMonth, months, daysOfWeek };
}

const MAX_DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function getNextCronRunAt(parsed: ParsedCron, afterMs: number, timezone?: string): number {
  const minDom = Math.min(...parsed.daysOfMonth);
  const hasReachableDay = Array.from(parsed.months).some(
    (m) => minDom <= MAX_DAYS_IN_MONTH[m - 1],
  );
  if (!hasReachableDay) {
    throw new Error('Impossible cron expression: day-of-month never occurs in specified month(s)');
  }

  const trimmedTz = timezone?.trim();
  if (!trimmedTz) {
    const date = new Date(afterMs);
    date.setSeconds(0, 0);
    date.setMinutes(date.getMinutes() + 1);

    const deadlineMs = afterMs + 366 * 4 * 24 * 60 * 60 * 1000;
    while (date.getTime() <= deadlineMs) {
      const month = date.getMonth() + 1;
      const dom = date.getDate();
      const dow = date.getDay();

      if (!parsed.months.has(month) || !parsed.daysOfMonth.has(dom) || !parsed.daysOfWeek.has(dow)) {
        date.setDate(date.getDate() + 1);
        date.setHours(0, 0, 0, 0);
        continue;
      }

      const hour = date.getHours();
      if (!parsed.hours.has(hour)) {
        date.setHours(hour + 1, 0, 0, 0);
        continue;
      }

      const minute = date.getMinutes();
      if (!parsed.minutes.has(minute)) {
        date.setMinutes(minute + 1);
        continue;
      }

      return date.getTime();
    }

    throw new Error('Could not find next cron occurrence within 4 years');
  }

  if (!isValidIanaTimezone(trimmedTz)) {
    throw new Error(`Invalid IANA timezone: '${trimmedTz}'`);
  }

  // Round strictly up to the next whole minute boundary in UTC epoch time
  let cursorMs = Math.floor(afterMs / 60_000) * 60_000 + 60_000;
  const deadlineMs = afterMs + 366 * 4 * 24 * 60 * 60 * 1000;

  while (cursorMs <= deadlineMs) {
    const parts = getZonedDateParts(cursorMs, trimmedTz);
    if (
      !parsed.months.has(parts.month) ||
      !parsed.daysOfMonth.has(parts.day) ||
      !parsed.daysOfWeek.has(parts.dow)
    ) {
      const remainingMinutesInDay = Math.max(1, (23 - parts.hour) * 60 + (60 - parts.minute));
      // Step conservatively across potential DST transition days
      const stepMinutes = remainingMinutesInDay > 120 ? remainingMinutesInDay - 60 : 1;
      cursorMs += stepMinutes * 60_000;
      continue;
    }

    if (!parsed.hours.has(parts.hour)) {
      const remainingMinutesInHour = Math.max(1, 60 - parts.minute);
      cursorMs += remainingMinutesInHour * 60_000;
      continue;
    }

    if (!parsed.minutes.has(parts.minute)) {
      cursorMs += 60_000;
      continue;
    }

    return cursorMs;
  }

  throw new Error('Could not find next cron occurrence within 4 years');
}

export class SchedulerService extends EventEmitter {
  private entries = new Map<string, InternalScheduleEntry>();
  private counter = 0;

  public createTimer(params: CreateTimerParams): ScheduleInfo {
    if (!Number.isFinite(params.durationSeconds) || params.durationSeconds <= 0) {
      throw new Error(`durationSeconds must be a positive number, got ${params.durationSeconds}`);
    }
    if (params.durationSeconds > MAX_DURATION_SECONDS) {
      throw new Error(
        `durationSeconds exceeds maximum allowed duration (${MAX_DURATION_SECONDS}s), got ${params.durationSeconds}`,
      );
    }
    if (!params.prompt || !params.prompt.trim()) {
      throw new Error('prompt is required for schedule');
    }

    const id = `sched_${Date.now()}_${++this.counter}`;
    const now = Date.now();
    const delayMs = Math.round(params.durationSeconds * 1000);
    const nextRunAt = now + delayMs;

    const entry: InternalScheduleEntry = {
      id,
      sessionId: params.sessionId,
      kind: 'timer',
      prompt: params.prompt,
      createdAt: now,
      nextRunAt,
      durationSeconds: params.durationSeconds,
      timerCondition: params.timerCondition ?? 'never',
      maxIterations: 1,
      iterations: 0,
      isDaemon: false,
      activeRunIds: new Set<string>(),
      queuedTriggers: [],
    };

    this.entries.set(id, entry);
    this.scheduleWait(entry, delayMs, () => {
      const current = this.entries.get(id);
      if (!current) return;
      current.iterations += 1;
      this.entries.delete(id);
      this.emit('schedule:triggered', {
        sessionId: current.sessionId,
        scheduleId: current.id,
        prompt: current.prompt,
        iteration: current.iterations,
      });
    });

    this.emit('schedule:created', {
      sessionId: entry.sessionId,
      scheduleId: entry.id,
      kind: entry.kind,
      prompt: entry.prompt,
      nextRunAt: entry.nextRunAt,
      durationSeconds: entry.durationSeconds,
      isDaemon: entry.isDaemon,
    });

    return this.toPublicInfo(entry);
  }

  public createCron(params: CreateCronParams): ScheduleInfo {
    if (!params.cronExpression || !params.cronExpression.trim()) {
      throw new Error('cronExpression is required');
    }
    if (!params.prompt || !params.prompt.trim()) {
      throw new Error('prompt is required for schedule');
    }
    if (params.maxIterations !== undefined && (!Number.isInteger(params.maxIterations) || params.maxIterations <= 0)) {
      throw new Error(`maxIterations must be a positive integer, got ${params.maxIterations}`);
    }
    const timezone = params.timezone?.trim() || undefined;
    if (timezone && !isValidIanaTimezone(timezone)) {
      throw new Error(`Invalid IANA timezone: '${timezone}'`);
    }
    const jitterMs =
      params.jitterMs !== undefined
        ? Math.max(0, Math.round(params.jitterMs))
        : 0;
    const maxParallelRuns =
      params.maxParallelRuns !== undefined && Number.isInteger(params.maxParallelRuns) && params.maxParallelRuns >= 1
        ? params.maxParallelRuns
        : 1;
    const initialIterations =
      params.initialIterations !== undefined && Number.isInteger(params.initialIterations) && params.initialIterations >= 0
        ? params.initialIterations
        : 0;

    const now = Date.now();
    if (params.expiresAt !== undefined) {
      if (!Number.isFinite(params.expiresAt)) {
        throw new Error(`expiresAt must be a valid timestamp, got ${params.expiresAt}`);
      }
      if (params.expiresAt <= now) {
        throw new Error('Schedule has already expired');
      }
    }
    if (params.maxIterations !== undefined && initialIterations >= params.maxIterations) {
      throw new Error(`Schedule has already reached maxIterations (${params.maxIterations})`);
    }

    const parsedCron = parseCronExpression(params.cronExpression);
    const id = params.id?.trim() || `sched_${Date.now()}_${++this.counter}`;

    if (this.entries.has(id)) {
      this.cancelSchedule(id, 'Replaced by updated schedule');
    }

    const scheduledFor = getNextCronRunAt(parsedCron, now, timezone);
    const jitterOffset = jitterMs > 0
      ? Math.max(
          0,
          Math.min(
            jitterMs,
            Math.round(
              params.jitterFn
                ? params.jitterFn(jitterMs)
                : Math.floor(Math.random() * (jitterMs + 1)),
            ),
          ),
        )
      : 0;

    const entry: InternalScheduleEntry = {
      id,
      sessionId: params.sessionId,
      kind: 'cron',
      prompt: params.prompt,
      createdAt: now,
      scheduledFor,
      nextRunAt: scheduledFor + jitterOffset,
      cronExpression: params.cronExpression.trim(),
      ...(timezone ? { timezone } : {}),
      ...(jitterMs > 0 ? { jitterMs } : {}),
      missedTriggerPolicy: params.missedTriggerPolicy ?? 'skip',
      overlapPolicy: params.overlapPolicy ?? 'parallel',
      maxParallelRuns:
        params.overlapPolicy === 'parallel' || params.overlapPolicy === undefined
          ? params.maxParallelRuns !== undefined
            ? maxParallelRuns
            : Number.MAX_SAFE_INTEGER
          : maxParallelRuns,
      ...(params.expiresAt !== undefined ? { expiresAt: params.expiresAt } : {}),
      maxIterations: params.maxIterations,
      iterations: initialIterations,
      isDaemon: params.isDaemon ?? false,
      parsedCron,
      jitterFn: params.jitterFn,
      activeRunIds: new Set<string>(),
      queuedTriggers: [],
    };

    this.entries.set(id, entry);

    if (params.expectedNextRunAt !== undefined && params.expectedNextRunAt <= now) {
      this.evaluateMissedTriggers(id, params.expectedNextRunAt, now);
    }

    if (this.entries.has(id)) {
      this.armNextCronTick(entry);
    }

    this.emit('schedule:created', {
      sessionId: entry.sessionId,
      scheduleId: entry.id,
      kind: entry.kind,
      prompt: entry.prompt,
      nextRunAt: entry.nextRunAt,
      cronExpression: entry.cronExpression,
      isDaemon: entry.isDaemon,
    });

    const liveEntry = this.entries.get(id) ?? entry;
    return this.toPublicInfo(liveEntry);
  }

  public markRunStarted(scheduleId: string, runId: string): boolean {
    const entry = this.entries.get(scheduleId);
    if (!entry) return false;
    entry.activeRunIds.add(runId);
    return true;
  }

  public markRunFinished(scheduleId: string, runId: string): void {
    const entry = this.entries.get(scheduleId);
    if (!entry) return;
    entry.activeRunIds.delete(runId);
    if (entry.overlapPolicy !== 'queue' || entry.queuedTriggers.length === 0) {
      return;
    }
    const maxParallel = this.getEffectiveMaxParallel(entry);
    if (entry.activeRunIds.size >= maxParallel) {
      return;
    }
    const nextQueued = entry.queuedTriggers.shift();
    if (!nextQueued) return;
    this.fireCronEntry(entry, nextQueued.scheduledFor, nextQueued.trigger, true);
  }

  public evaluateMissedTriggers(
    scheduleId: string,
    expectedNextRunAt: number,
    nowMs = Date.now(),
  ): 'none' | 'skipped' | 'catch_up_once' {
    const entry = this.entries.get(scheduleId);
    if (!entry || entry.kind !== 'cron' || !entry.parsedCron) {
      return 'none';
    }
    if (expectedNextRunAt > nowMs) {
      return 'none';
    }
    if (entry.expiresAt !== undefined && nowMs >= entry.expiresAt) {
      this.expireEntry(entry);
      return 'skipped';
    }

    const policy = entry.missedTriggerPolicy ?? 'skip';
    const nextNominal = getNextCronRunAt(entry.parsedCron, nowMs, entry.timezone);
    entry.scheduledFor = nextNominal;
    entry.nextRunAt = this.computeArmedTime(entry, nextNominal);

    if (policy === 'catch_up_once') {
      this.emit('schedule:missed', {
        sessionId: entry.sessionId,
        scheduleId: entry.id,
        expectedNextRunAt,
        detectedAt: nowMs,
        policy,
        action: 'catch_up_once',
      });
      this.fireCronEntry(entry, expectedNextRunAt, 'catch_up', false);
      return 'catch_up_once';
    }

    this.emit('schedule:missed', {
      sessionId: entry.sessionId,
      scheduleId: entry.id,
      expectedNextRunAt,
      detectedAt: nowMs,
      policy,
      action: 'skipped',
    });
    return 'skipped';
  }

  /**
   * Notifies the scheduler that a wakeup event occurred for a session.
   * Cancels any one-shot timers whose timerCondition matches ('any' or sourceId).
   */
  public notifyWakeupEvent(sessionId: string, sourceId?: string): string[] {
    const cancelledIds: string[] = [];
    for (const entry of Array.from(this.entries.values())) {
      if (entry.sessionId !== sessionId || entry.kind !== 'timer') continue;
      const cond = entry.timerCondition;
      if (!cond || cond === 'never') continue;

      if (cond === 'any' || (sourceId && cond === sourceId)) {
        const reason =
          cond === 'any'
            ? 'Cancelled early by wakeup event'
            : `Cancelled early by wakeup event from ${sourceId}`;
        if (this.cancelSchedule(entry.id, reason)) {
          cancelledIds.push(entry.id);
        }
      }
    }
    return cancelledIds;
  }

  public listSchedules(sessionId?: string): ScheduleInfo[] {
    const result: ScheduleInfo[] = [];
    for (const entry of this.entries.values()) {
      if (sessionId && entry.sessionId !== sessionId) continue;
      result.push(this.toPublicInfo(entry));
    }
    return result;
  }

  public cancelSchedule(
    scheduleId: string,
    reason = 'Cancelled',
    expectedSessionId?: string,
  ): boolean {
    const entry = this.entries.get(scheduleId);
    if (!entry) return false;
    if (expectedSessionId && entry.sessionId !== expectedSessionId) {
      return false;
    }

    if (entry.timerHandle) {
      clearTimeout(entry.timerHandle);
      entry.timerHandle = undefined;
    }
    this.entries.delete(scheduleId);

    this.emit('schedule:cancelled', {
      sessionId: entry.sessionId,
      scheduleId: entry.id,
      reason,
    });
    return true;
  }

  public cancelSessionSchedules(sessionId: string, includeDaemon = false): number {
    let count = 0;
    for (const entry of Array.from(this.entries.values())) {
      if (entry.sessionId !== sessionId) continue;
      if (!includeDaemon && entry.isDaemon) continue;
      if (this.cancelSchedule(entry.id, 'Session cancelled or reset')) {
        count++;
      }
    }
    return count;
  }

  public cancelAllSchedules(includeDaemon = true): number {
    let count = 0;
    for (const entry of Array.from(this.entries.values())) {
      if (!includeDaemon && entry.isDaemon) continue;
      if (this.cancelSchedule(entry.id, 'All schedules cancelled')) {
        count++;
      }
    }
    return count;
  }

  public dispose(): void {
    for (const entry of this.entries.values()) {
      if (entry.timerHandle) {
        clearTimeout(entry.timerHandle);
        entry.timerHandle = undefined;
      }
    }
    this.entries.clear();
    this.removeAllListeners();
  }

  private getEffectiveMaxParallel(entry: InternalScheduleEntry): number {
    if (entry.overlapPolicy === 'parallel') {
      return entry.maxParallelRuns && entry.maxParallelRuns >= 1
        ? entry.maxParallelRuns
        : 1;
    }
    return 1;
  }

  private computeArmedTime(entry: InternalScheduleEntry, scheduledFor: number): number {
    const maxJitter = entry.jitterMs ?? 0;
    if (maxJitter <= 0) return scheduledFor;
    const raw = entry.jitterFn
      ? entry.jitterFn(maxJitter)
      : Math.floor(Math.random() * (maxJitter + 1));
    const offset = Math.max(0, Math.min(maxJitter, Math.round(raw)));
    return scheduledFor + offset;
  }

  private expireEntry(entry: InternalScheduleEntry): void {
    if (entry.timerHandle) {
      clearTimeout(entry.timerHandle);
      entry.timerHandle = undefined;
    }
    this.entries.delete(entry.id);
    this.emit('schedule:expired', {
      sessionId: entry.sessionId,
      scheduleId: entry.id,
      expiresAt: entry.expiresAt,
    });
    this.emit('schedule:cancelled', {
      sessionId: entry.sessionId,
      scheduleId: entry.id,
      reason: 'Expired',
    });
  }

  private fireCronEntry(
    entry: InternalScheduleEntry,
    scheduledFor: number,
    trigger: 'schedule' | 'catch_up',
    fromQueue: boolean,
  ): void {
    const now = Date.now();
    if (entry.expiresAt !== undefined && now >= entry.expiresAt) {
      this.expireEntry(entry);
      return;
    }

    const overlapPolicy = entry.overlapPolicy ?? 'parallel';
    const maxParallel = this.getEffectiveMaxParallel(entry);
    if (!fromQueue && entry.activeRunIds.size >= maxParallel) {
      if (overlapPolicy === 'skip') {
        this.emit('schedule:skipped', {
          sessionId: entry.sessionId,
          scheduleId: entry.id,
          scheduledFor,
          reason: 'overlap_skip',
        });
        return;
      }
      if (overlapPolicy === 'queue') {
        if (entry.queuedTriggers.length < MAX_QUEUED_TRIGGERS) {
          entry.queuedTriggers.push({ scheduledFor, trigger });
          this.emit('schedule:queued', {
            sessionId: entry.sessionId,
            scheduleId: entry.id,
            scheduledFor,
            queueDepth: entry.queuedTriggers.length,
          });
        } else {
          this.emit('schedule:skipped', {
            sessionId: entry.sessionId,
            scheduleId: entry.id,
            scheduledFor,
            reason: 'queue_full',
          });
        }
        return;
      }
      this.emit('schedule:skipped', {
        sessionId: entry.sessionId,
        scheduleId: entry.id,
        scheduledFor,
        reason: 'parallel_limit_reached',
      });
      return;
    }

    entry.iterations += 1;
    const iteration = entry.iterations;
    const reachedMax =
      entry.maxIterations !== undefined && iteration >= entry.maxIterations;

    if (reachedMax) {
      if (entry.timerHandle) {
        clearTimeout(entry.timerHandle);
        entry.timerHandle = undefined;
      }
      this.entries.delete(entry.id);
    }

    this.emit('schedule:triggered', {
      sessionId: entry.sessionId,
      scheduleId: entry.id,
      prompt: entry.prompt,
      iteration,
      scheduledFor,
      trigger,
    });

    if (reachedMax) {
      this.emit('schedule:cancelled', {
        sessionId: entry.sessionId,
        scheduleId: entry.id,
        reason: `Reached maxIterations (${entry.maxIterations})`,
      });
    }
  }

  private armNextCronTick(entry: InternalScheduleEntry): void {
    if (!entry.parsedCron || !entry.nextRunAt) return;
    const now = Date.now();
    if (entry.expiresAt !== undefined && entry.nextRunAt > entry.expiresAt) {
      if (now >= entry.expiresAt) {
        this.expireEntry(entry);
      } else {
        const remainingToExpiry = Math.max(0, entry.expiresAt - now);
        this.scheduleWait(entry, remainingToExpiry, () => {
          const current = this.entries.get(entry.id);
          if (current) {
            this.expireEntry(current);
          }
        });
      }
      return;
    }

    const delayMs = Math.max(0, entry.nextRunAt - now);
    this.scheduleWait(entry, delayMs, () => {
      const current = this.entries.get(entry.id);
      if (!current || !current.parsedCron) return;

      const scheduledFor = current.scheduledFor ?? current.nextRunAt ?? Date.now();
      if (current.expiresAt !== undefined && Date.now() >= current.expiresAt) {
        this.expireEntry(current);
        return;
      }

      // Advance from nominal scheduledFor (prevents jitter drift)
      const afterMs = Math.max(scheduledFor, Date.now() - 1000);
      const nextNominal = getNextCronRunAt(current.parsedCron, afterMs, current.timezone);
      current.scheduledFor = nextNominal;
      current.nextRunAt = this.computeArmedTime(current, nextNominal);

      this.fireCronEntry(current, scheduledFor, 'schedule', false);

      if (this.entries.has(current.id)) {
        this.armNextCronTick(current);
      }
    });
  }

  private scheduleWait(
    entry: InternalScheduleEntry,
    remainingMs: number,
    onReady: () => void,
  ): void {
    if (remainingMs > MAX_TIMEOUT_MS) {
      entry.timerHandle = setTimeout(() => {
        if (!this.entries.has(entry.id)) return;
        const nextRemainingMs = entry.nextRunAt
          ? Math.max(0, entry.nextRunAt - Date.now())
          : remainingMs - MAX_TIMEOUT_MS;
        this.scheduleWait(entry, nextRemainingMs, onReady);
      }, MAX_TIMEOUT_MS);
    } else {
      entry.timerHandle = setTimeout(onReady, Math.max(0, remainingMs));
    }
    entry.timerHandle.unref?.();
  }

  private toPublicInfo(entry: InternalScheduleEntry): ScheduleInfo {
    return {
      id: entry.id,
      sessionId: entry.sessionId,
      kind: entry.kind,
      prompt: entry.prompt,
      createdAt: entry.createdAt,
      nextRunAt: entry.nextRunAt,
      durationSeconds: entry.durationSeconds,
      cronExpression: entry.cronExpression,
      ...(entry.timezone ? { timezone: entry.timezone } : {}),
      ...(entry.jitterMs !== undefined ? { jitterMs: entry.jitterMs } : {}),
      ...(entry.missedTriggerPolicy ? { missedTriggerPolicy: entry.missedTriggerPolicy } : {}),
      ...(entry.overlapPolicy ? { overlapPolicy: entry.overlapPolicy } : {}),
      ...(entry.maxParallelRuns !== undefined && entry.maxParallelRuns < Number.MAX_SAFE_INTEGER
        ? { maxParallelRuns: entry.maxParallelRuns }
        : {}),
      ...(entry.expiresAt !== undefined ? { expiresAt: entry.expiresAt } : {}),
      ...(entry.scheduledFor !== undefined ? { scheduledFor: entry.scheduledFor } : {}),
      timerCondition: entry.timerCondition,
      maxIterations: entry.maxIterations,
      iterations: entry.iterations,
      isDaemon: entry.isDaemon,
    };
  }
}
