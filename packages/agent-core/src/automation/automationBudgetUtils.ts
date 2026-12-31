import {
  roundUsd,
  type AutomationDefinition,
  type AutomationMonthlyCostSummary,
  type AutomationRunRecord,
} from '@harni/types';
import { isValidIanaTimezone } from '../scheduler/schedulerService.js';

function safeTimezone(timezone: string): string {
  const trimmed = timezone.trim();
  return trimmed && isValidIanaTimezone(trimmed) ? trimmed : 'UTC';
}

function getZonedYearMonthDayHourMinSec(
  epochMs: number,
  timezone: string,
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTimezone(timezone),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(new Date(epochMs));
  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = Number.parseInt(part.value, 10);
    }
  }
  return {
    year: map.year ?? 1970,
    month: map.month ?? 1,
    day: map.day ?? 1,
    hour: (map.hour ?? 0) % 24,
    minute: map.minute ?? 0,
    second: map.second ?? 0,
  };
}

/**
 * Returns the calendar month key (`YYYY-MM`) evaluated in the automation's IANA timezone.
 */
export function getAutomationMonthKey(epochMs: number, timezone: string): string {
  const { year, month } = getZonedYearMonthDayHourMinSec(epochMs, timezone);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

/**
 * Computes the UTC epoch ms corresponding to the next calendar month's 1st day at 00:00:00
 * in the specified IANA timezone (DST-safe via iterative zoned offset convergence).
 */
export function getNextMonthResetAt(epochMs: number, timezone: string): number {
  const tz = safeTimezone(timezone);
  const { year, month } = getZonedYearMonthDayHourMinSec(epochMs, tz);
  const targetYear = month === 12 ? year + 1 : year;
  const targetMonth = month === 12 ? 1 : month + 1;
  const targetUtcAsLocal = Date.UTC(targetYear, targetMonth - 1, 1, 0, 0, 0, 0);

  let guess = targetUtcAsLocal;
  for (let i = 0; i < 4; i += 1) {
    const zoned = getZonedYearMonthDayHourMinSec(guess, tz);
    const zonedAsUtc = Date.UTC(
      zoned.year,
      zoned.month - 1,
      zoned.day,
      zoned.hour,
      zoned.minute,
      zoned.second,
      0,
    );
    const delta = targetUtcAsLocal - zonedAsUtc;
    if (delta === 0) break;
    guess += delta;
  }

  return guess;
}

export function isMonthRolloverNeeded(
  storedMonthKey: string | undefined,
  nowMs: number,
  timezone: string,
): boolean {
  if (!storedMonthKey) return true;
  return storedMonthKey !== getAutomationMonthKey(nowMs, timezone);
}

/**
 * Builds a truthful monthly cost summary using ONLY measured usage values.
 * Runs lacking provider-reported usage are counted as unmeasured rather than estimated.
 */
export function buildMonthlyCostSummary(
  def: AutomationDefinition,
  runsInMonth: AutomationRunRecord[],
  nowMs = Date.now(),
): AutomationMonthlyCostSummary {
  const timezone = safeTimezone(def.timezone);
  const monthKey = getAutomationMonthKey(nowMs, timezone);
  const nextResetAt = getNextMonthResetAt(nowMs, timezone);

  let prodMeasuredTokens = 0;
  let prodMeasuredCostUsd = 0;
  let prodMeasuredRuns = 0;
  let prodUnmeasuredRuns = 0;

  let decMeasuredTokens = 0;
  let decMeasuredCostUsd = 0;
  let decMeasuredCalls = 0;
  let decTotalCalls = 0;
  let decUnmeasuredRuns = 0;
  let decNotInvokedRuns = 0;

  let unmeasuredRuns = 0;

  for (const run of runsInMonth) {
    const lu = run.layerUsage;
    if (!lu) {
      unmeasuredRuns += 1;
      prodUnmeasuredRuns += 1;
      decNotInvokedRuns += 1;
      continue;
    }

    let runHasUnmeasured = false;
    if (lu.production.status === 'measured') {
      prodMeasuredRuns += 1;
      prodMeasuredTokens += Math.max(0, lu.production.totalTokens ?? 0);
      if (lu.production.costStatus === 'measured' && lu.production.costUsd !== undefined) {
        prodMeasuredCostUsd += Math.max(0, lu.production.costUsd);
      }
    } else if (lu.production.status === 'unmeasured') {
      prodUnmeasuredRuns += 1;
      runHasUnmeasured = true;
    }

    if (lu.decision.status === 'measured') {
      decMeasuredTokens += Math.max(0, lu.decision.totalTokens ?? 0);
      if (lu.decision.costStatus === 'measured' && lu.decision.costUsd !== undefined) {
        decMeasuredCostUsd += Math.max(0, lu.decision.costUsd);
      }
      decMeasuredCalls += Math.max(0, lu.decision.measuredCalls ?? lu.decision.calls ?? 0);
      decTotalCalls += Math.max(0, lu.decision.calls ?? 0);
    } else if (lu.decision.status === 'unmeasured') {
      decUnmeasuredRuns += 1;
      decTotalCalls += Math.max(0, lu.decision.calls ?? 0);
      runHasUnmeasured = true;
    } else {
      decNotInvokedRuns += 1;
    }

    if (runHasUnmeasured) {
      unmeasuredRuns += 1;
    }
  }

  prodMeasuredCostUsd = roundUsd(prodMeasuredCostUsd);
  decMeasuredCostUsd = roundUsd(decMeasuredCostUsd);

  const combinedMeasuredTokens = prodMeasuredTokens + decMeasuredTokens;
  const combinedMeasuredCostUsd = roundUsd(prodMeasuredCostUsd + decMeasuredCostUsd);

  const monthlyMaxTokens = Math.max(1, def.budget.monthlyMaxTokens);
  const monthlyMaxCostUsd = Math.max(0.0001, def.budget.monthlyMaxCostUsd);

  const tokenUtilizationPct = Math.min(
    999.9,
    Math.round((combinedMeasuredTokens / monthlyMaxTokens) * 1000) / 10,
  );
  const costUtilizationPct = Math.min(
    999.9,
    Math.round((combinedMeasuredCostUsd / monthlyMaxCostUsd) * 1000) / 10,
  );

  const isOverBudget =
    combinedMeasuredTokens >= monthlyMaxTokens || combinedMeasuredCostUsd >= monthlyMaxCostUsd;

  return {
    automationId: def.id,
    automationName: def.name,
    enabled: def.enabled,
    ...(def.pausedReason ? { pausedReason: def.pausedReason } : {}),
    monthKey,
    timezone,
    nextResetAt,
    monthlyMaxTokens,
    monthlyMaxCostUsd,
    production: {
      measuredTokens: prodMeasuredTokens,
      measuredCostUsd: prodMeasuredCostUsd,
      measuredRuns: prodMeasuredRuns,
      unmeasuredRuns: prodUnmeasuredRuns,
    },
    decision: {
      measuredTokens: decMeasuredTokens,
      measuredCostUsd: decMeasuredCostUsd,
      measuredCalls: decMeasuredCalls,
      totalCalls: decTotalCalls,
      unmeasuredRuns: decUnmeasuredRuns,
      notInvokedRuns: decNotInvokedRuns,
    },
    combinedMeasuredTokens,
    combinedMeasuredCostUsd,
    tokenUtilizationPct,
    costUtilizationPct,
    isOverBudget,
    totalRunsInMonth: runsInMonth.length,
    unmeasuredRuns,
  };
}
