import { isMonthKey } from '@/lib/time';
import type { EmploymentType } from '@/types';

export type SalaryDeductionType = 'TDS' | 'PF';

export const PAY_DAYS_BASIS = 30;
export const DEFAULT_TDS_RATE_PCT = 2;
export const DEFAULT_PF_RATE_PCT = 12;
export const SALARY_MAX_DIGITS = 7;
export const SALARY_MAX_INPUT_AMOUNT = 9_999_999; // 7 digits in UI
export const SALARY_MAX_DB_AMOUNT = 10_000_000;
export const SALARY_NOT_ENABLED_MESSAGE = 'Salary is not turned on yet';

const MONTH_FULL_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});

const inrDecimalFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Formats a rupee value using Indian grouping (e.g. `₹23,684`). */
export function formatInr(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.max(0, roundRupeesHalfUp(amount)) : 0;
  return inrFormatter.format(safe);
}

/** Formats a rupee value with 2 decimals and Indian grouping (e.g. `₹1,057.69`). */
export function formatInrDecimal(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.max(0, Math.round(amount * 100) / 100) : 0;
  return inrDecimalFormatter.format(safe);
}

/** Formats a deduction rupee amount; zero always renders as `₹0` with NO minus sign. */
export function formatDeductionInr(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.max(0, roundRupeesHalfUp(amount)) : 0;
  return safe > 0 ? `−${inrFormatter.format(safe)}` : inrFormatter.format(0);
}

/** Rounds a non-negative value to whole rupees, half up (never negative, never -0). */
export function roundRupeesHalfUp(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const rounded = Math.floor(value + 0.5 + 1e-9);
  return rounded <= 0 ? 0 : rounded;
}

/** Returns the live deduction type & default rate from the employee's employment type. */
export function deductionForEmploymentType(
  employmentType: EmploymentType,
  rates?: { tdsRatePct?: number; pfRatePct?: number },
): { deductionType: SalaryDeductionType; ratePct: number; label: string } {
  if (employmentType === 'Trainee') {
    const ratePct = rates?.tdsRatePct ?? DEFAULT_TDS_RATE_PCT;
    return { deductionType: 'TDS', ratePct, label: `TDS (${ratePct}%)` };
  }
  const ratePct = rates?.pfRatePct ?? DEFAULT_PF_RATE_PCT;
  return { deductionType: 'PF', ratePct, label: `PF (${ratePct}%)` };
}

export interface SalaryBreakdownInput {
  salary: number;
  /** Ignored for pay rate (always uses fixed PAY_DAYS_BASIS = 30); kept optional for display compatibility. */
  workingDays?: number;
  lopDays: number;
  employmentType: EmploymentType;
  tdsRatePct?: number;
  pfRatePct?: number;
}

export interface SalaryBreakdown {
  salary: number;
  deductionType: SalaryDeductionType;
  rate: number;
  payDaysBasis: number;
  workingDays: number;
  lopDays: number;
  paidDays: number;
  dayRate: number;
  lopAmount: number;
  earned: number;
  deductionAmount: number;
  net: number;
}

/**
 * Pure salary calculation matching `public.get_my_salary_report(DATE)`:
 *  - Fixed 30-day pay basis (`PAY_DAYS_BASIS = 30`) in every month (28, 30, or 31 days)
 *  - day_rate = round(salary / 30, 2)
 *  - clamped_lop = min(30, max(0, lop_days))
 *  - paid_days = max(0, 30 - clamped_lop)
 *  - lop_amount = round(salary / 30 * clamped_lop) half up (capped at salary)
 *  - earned = max(0, salary - lop_amount)
 *  - deduction_amount = round(rate / 100 * earned) half up (Trainee: TDS, Permanent: PF)
 *  - net = max(0, earned - deduction_amount)
 * Leave taken from balance is paid and not deducted; Sundays & holidays are paid.
 * Late penalties are leave, not money, and never appear here.
 */
export function computeSalaryBreakdown(input: SalaryBreakdownInput): SalaryBreakdown {
  const salary = Number.isFinite(input.salary) ? Math.max(0, roundRupeesHalfUp(input.salary)) : 0;
  const payDaysBasis = PAY_DAYS_BASIS;
  const workingDays =
    input.workingDays !== undefined && Number.isFinite(input.workingDays)
      ? Math.max(0, Math.floor(input.workingDays))
      : payDaysBasis;
  const lopDays = Number.isFinite(input.lopDays)
    ? Math.max(0, Math.round(input.lopDays * 100) / 100)
    : 0;
  const clampedLopDays = Math.min(payDaysBasis, lopDays);
  const paidDays = Math.max(0, Math.round((payDaysBasis - clampedLopDays) * 100) / 100);

  const { deductionType, ratePct } = deductionForEmploymentType(input.employmentType, {
    tdsRatePct: input.tdsRatePct,
    pfRatePct: input.pfRatePct,
  });
  const rate = Math.max(0, Math.min(50, ratePct));

  const dayRate = Math.round((salary / payDaysBasis) * 100) / 100;
  const rawLopAmount = roundRupeesHalfUp((salary / payDaysBasis) * clampedLopDays);
  const lopAmount = Math.min(salary, rawLopAmount);
  const earned = Math.max(0, salary - lopAmount);
  const rawDeduction = roundRupeesHalfUp((rate / 100) * earned);
  const deductionAmount = Math.min(earned, rawDeduction);
  const net = Math.max(0, earned - deductionAmount);

  return {
    salary,
    deductionType,
    rate,
    payDaysBasis,
    workingDays,
    lopDays,
    paidDays,
    dayRate,
    lopAmount,
    earned,
    deductionAmount,
    net,
  };
}

export interface SalaryFormValidation {
  ok: boolean;
  amount: number | null;
  effectiveMonth: string | null;
  amountError: string | null;
  monthError: string | null;
}

/** Validates the Add/Edit salary sheet fields cleanly without throwing. */
export function validateSalaryForm(
  rawAmount: string,
  effectiveMonth: string,
  currentMonth: string,
): SalaryFormValidation {
  const cleaned = rawAmount.replace(/[\s,₹]/g, '').trim();
  let amount: number | null = null;
  let amountError: string | null = null;

  if (!cleaned) {
    amountError = 'Enter your monthly salary.';
  } else if (!/^\d+$/.test(cleaned)) {
    amountError = 'Use whole numbers only (digits 0–9).';
  } else if (cleaned.length > SALARY_MAX_DIGITS) {
    amountError = `Enter up to ${SALARY_MAX_DIGITS} digits.`;
  } else {
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      amountError = 'Salary must be greater than ₹0.';
    } else if (parsed > SALARY_MAX_INPUT_AMOUNT) {
      amountError = 'Maximum allowed amount is ₹99,99,999.';
    } else {
      amount = parsed;
    }
  }

  let monthError: string | null = null;
  let validMonth: string | null = null;
  if (!effectiveMonth || !isMonthKey(effectiveMonth)) {
    monthError = 'Choose a valid month.';
  } else if (effectiveMonth > currentMonth) {
    monthError = 'Cannot choose a future month.';
  } else {
    validMonth = effectiveMonth;
  }

  return {
    ok: !amountError && !monthError,
    amount,
    effectiveMonth: validMonth,
    amountError,
    monthError,
  };
}

/** Converts `YYYY-MM` to `YYYY-MM-01` for PostgreSQL `DATE` RPC arguments. */
export function monthKeyToFirstDate(monthKey: string): string {
  return `${monthKey}-01`;
}

/** Formats `YYYY-MM` as `December 2026`. */
export function formatSalaryMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return monthKey;
  return `${MONTH_FULL_NAMES[m - 1]} ${y}`;
}

export type AdminSalaryFilter = 'all' | 'trainee' | 'employee' | 'missing';

/** Filters admin view-only salary rows by search term and tab chip. */
export function filterAdminSalaryRows<
  T extends { name: string; code: string; type: EmploymentType; monthlyAmount: number | null },
>(rows: readonly T[], search: string, filter: AdminSalaryFilter): T[] {
  const q = search.trim().toLowerCase();
  return rows.filter((row) => {
    if (filter === 'trainee' && row.type !== 'Trainee') return false;
    if (filter === 'employee' && row.type !== 'Permanent') return false;
    if (filter === 'missing' && row.monthlyAmount !== null) return false;
    if (!q) return true;
    return row.name.toLowerCase().includes(q) || row.code.toLowerCase().includes(q);
  });
}
