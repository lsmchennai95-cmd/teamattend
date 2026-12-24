import { computeSalaryBreakdown, PAY_DAYS_BASIS, roundRupeesHalfUp } from '@/lib/salary';
import { addMonths } from '@/lib/time';
import type { EmploymentType } from '@/types';

const MONTH_SHORT_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export const MAX_STREAK_MONTHS = 6;

/** Formats `YYYY-MM` as `Dec 2026`. */
export function formatShortMonthYear(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return monthKey;
  return `${MONTH_SHORT_NAMES[m - 1]} ${y}`;
}

export interface WaffleCounts {
  netSquares: number;
  dedSquares: number;
  lopSquares: number;
}

/**
 * Splits every ₹100 into net, deduction (TDS/PF), and LOP squares.
 * Always returns non-negative integers summing to exactly 100.
 */
export function computeWaffleCounts(params: {
  salary: number;
  deductionAmount: number;
  lopAmount: number;
}): WaffleCounts {
  const salary = Number.isFinite(params.salary) && params.salary > 0 ? params.salary : 0;
  if (salary <= 0) {
    return { netSquares: 100, dedSquares: 0, lopSquares: 0 };
  }

  const dedRaw = Math.max(0, Number.isFinite(params.deductionAmount) ? params.deductionAmount : 0);
  const lopRaw = Math.max(0, Number.isFinite(params.lopAmount) ? params.lopAmount : 0);

  let dedSquares = Math.min(100, roundRupeesHalfUp((dedRaw / salary) * 100));
  let lopSquares = Math.min(100, roundRupeesHalfUp((lopRaw / salary) * 100));

  if (dedSquares + lopSquares > 100) {
    // Clamp proportionally to guarantee netSquares >= 0 and total === 100.
    const overflow = dedSquares + lopSquares - 100;
    if (lopSquares >= dedSquares) {
      lopSquares = Math.max(0, lopSquares - overflow);
    } else {
      dedSquares = Math.max(0, dedSquares - overflow);
    }
    if (dedSquares + lopSquares > 100) {
      dedSquares = Math.max(0, 100 - lopSquares);
    }
  }

  const netSquares = 100 - dedSquares - lopSquares;
  return { netSquares, dedSquares, lopSquares };
}

export interface EarningLiveResult {
  elapsed: number;
  daysRemaining: number;
  payDaysBasis: number;
  earnedSoFar: number;
  remaining: number;
  percent: number;
}

/**
 * Pure estimate for the current month's "Earning live" card.
 * `today` must be an IST `YYYY-MM-DD` date key.
 */
export function computeEarningLive(params: {
  today: string;
  dayRate: number;
  lopDays: number;
  earned: number;
  payDaysBasis?: number;
}): EarningLiveResult {
  const payDaysBasis =
    params.payDaysBasis && params.payDaysBasis > 0 ? Math.floor(params.payDaysBasis) : PAY_DAYS_BASIS;
  const dayPart = Number(params.today.slice(8, 10));
  const elapsed = Number.isFinite(dayPart)
    ? Math.min(payDaysBasis, Math.max(1, Math.floor(dayPart)))
    : 1;

  const safeEarned = Math.max(0, Number.isFinite(params.earned) ? roundRupeesHalfUp(params.earned) : 0);
  const safeDayRate = Math.max(0, Number.isFinite(params.dayRate) ? params.dayRate : 0);
  const safeLop = Math.max(0, Number.isFinite(params.lopDays) ? params.lopDays : 0);

  const payableElapsed = Math.max(0, elapsed - Math.min(safeLop, elapsed));
  const rawEarnedSoFar = roundRupeesHalfUp(safeDayRate * payableElapsed);
  const earnedSoFar = Math.min(safeEarned, Math.max(0, rawEarnedSoFar));
  const remaining = Math.max(0, safeEarned - earnedSoFar);
  const percent = safeEarned > 0 ? Math.min(100, Math.max(0, (earnedSoFar / safeEarned) * 100)) : 0;
  const daysRemaining = Math.max(0, payDaysBasis - elapsed);

  return {
    elapsed,
    daysRemaining,
    payDaysBasis,
    earnedSoFar,
    remaining,
    percent,
  };
}

/**
 * Approximate take-home cost of 1 LOP day using the existing `computeSalaryBreakdown`
 * helper (net with 0 LOP minus net with 1 LOP).
 */
export function computeLopDayCost(params: {
  salary: number;
  employmentType: EmploymentType;
  tdsRatePct?: number;
  pfRatePct?: number;
}): number {
  if (!Number.isFinite(params.salary) || params.salary <= 0) return 0;
  const zero = computeSalaryBreakdown({
    salary: params.salary,
    lopDays: 0,
    employmentType: params.employmentType,
    tdsRatePct: params.tdsRatePct,
    pfRatePct: params.pfRatePct,
  });
  const one = computeSalaryBreakdown({
    salary: params.salary,
    lopDays: 1,
    employmentType: params.employmentType,
    tdsRatePct: params.tdsRatePct,
    pfRatePct: params.pfRatePct,
  });
  return Math.max(0, zero.net - one.net);
}

export interface StreakMonthStatus {
  hasSalary: boolean;
  lopDays: number;
}

/**
 * Counts consecutive previous full months (starting from last month, up to `maxMonths`)
 * with a salary entered and `lopDays === 0`. Stops at the first missing month, failure,
 * or month with LOP > 0.
 */
export function computeNoLopStreak(
  monthsMostRecentFirst: ReadonlyArray<StreakMonthStatus | null>,
  maxMonths = MAX_STREAK_MONTHS,
): number {
  let count = 0;
  const limit = Math.min(maxMonths, monthsMostRecentFirst.length);
  for (let i = 0; i < limit; i += 1) {
    const item = monthsMostRecentFirst[i];
    if (!item || !item.hasSalary || item.lopDays > 0) break;
    count += 1;
  }
  return count;
}

/**
 * Fetches up to 6 previous full months in parallel via the existing read-only RPC,
 * caching only `{ hasSalary, lopDays }` in memory for the current visit (never amounts,
 * never localStorage/sessionStorage).
 */
export async function fetchNoLopStreak(
  currentMonth: string,
  fetchMonth: (monthKey: string) => Promise<{ hasSalary: boolean; lopDays: number }>,
  cache?: Map<string, StreakMonthStatus | null>,
): Promise<number> {
  const prevMonths = Array.from({ length: MAX_STREAK_MONTHS }, (_, idx) =>
    addMonths(currentMonth, -(idx + 1)),
  );

  const results = await Promise.all(
    prevMonths.map(async (monthKey): Promise<StreakMonthStatus | null> => {
      if (cache?.has(monthKey)) {
        return cache.get(monthKey) ?? null;
      }
      try {
        const res = await fetchMonth(monthKey);
        const status: StreakMonthStatus = {
          hasSalary: Boolean(res.hasSalary),
          lopDays: Number.isFinite(res.lopDays) ? Math.max(0, res.lopDays) : 0,
        };
        cache?.set(monthKey, status);
        return status;
      } catch {
        cache?.set(monthKey, null);
        return null;
      }
    }),
  );

  return computeNoLopStreak(results, MAX_STREAK_MONTHS);
}
