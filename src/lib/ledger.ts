import type { DaySummary } from './attendanceRules';
import type { PolicyVersion } from './policies';
import { addMonths, daysInclusive, monthLast, monthOfKey, monthRange } from './time';

/**
 * Append-only leave ledger (brief §5). The balance is the sum of `leaveTransactions.amount` (signed days)
 * plus, for months not yet closed, the projected accrual minus the projected late deduction.
 */

export type LedgerType = 'accrual' | 'leave_used' | 'late_deduction' | 'adjustment' | 'reversal';

export interface LedgerEntry {
  employeeUid: string;
  /** `YYYY-MM`. */
  month: string;
  type: LedgerType;
  amount: number;
}

/** Deterministic ids make month close and leave writes idempotent (a second create fails or is skipped). */
export const ledgerIds = {
  accrual: (uid: string, month: string) => `${uid}_${month}_accrual`,
  late: (uid: string, month: string) => `${uid}_${month}_late`,
  carry: (uid: string, month: string) => `${uid}_${month}_carry`,
  leaveUsed: (recordId: string) => `${recordId}_used`,
  reversal: (recordId: string) => `${recordId}_reversal`,
  summary: (uid: string, month: string) => `${uid}_${month}`,
};

const clean = (n: number) => (Object.is(n, -0) ? 0 : n);

/** `max(0, lateCount − freeLates) × deduction`, using the version in force for that month. */
export function lateDeduction(
  lateCount: number,
  version: Pick<PolicyVersion, 'allowedLateCount' | 'lateDeduction'>,
): number {
  return Math.max(0, lateCount - version.allowedLateCount) * version.lateDeduction;
}

/**
 * Accrual for a month. Nothing before the joining month. The joining month gets the full entitlement,
 * unless proration is on: then the remaining calendar days' share, rounded down to a half day.
 */
export function monthlyAccrual(
  month: string,
  joiningDate: string,
  version: Pick<PolicyVersion, 'monthlyLeaveCredit'>,
  prorateFirstMonth: boolean,
): number {
  const joinMonth = monthOfKey(joiningDate);
  if (month < joinMonth) return 0;
  if (month > joinMonth || !prorateFirstMonth) return version.monthlyLeaveCredit;
  const last = monthLast(month);
  const share = daysInclusive(joiningDate, last) / Number(last.slice(8));
  return Math.floor(version.monthlyLeaveCredit * share * 2) / 2;
}

export const ledgerSum = (entries: Pick<LedgerEntry, 'amount'>[]): number =>
  clean(entries.reduce((sum, e) => sum + e.amount, 0));

/** Months whose accrual and late deduction are not yet in the ledger, from the first open one to `currentMonth`. */
export function openMonths(lastClosedMonth: string, joiningDate: string, currentMonth: string): string[] {
  const joinMonth = monthOfKey(joiningDate);
  const firstOpen = lastClosedMonth ? addMonths(lastClosedMonth, 1) : joinMonth;
  return monthRange(firstOpen > joinMonth ? firstOpen : joinMonth, currentMonth);
}

export interface OpenMonthFigures {
  month: string;
  accrual: number;
  /** Projected from attendance so far; labelled "projected" in the UI. */
  lateDeduction: number;
}

export interface Balance {
  ledger: number;
  projectedAccrual: number;
  projectedLateDeduction: number;
  balance: number;
  /** Days of leave used (leave_used minus reversals), across all months. */
  used: number;
}

export function liveBalance(entries: LedgerEntry[], open: OpenMonthFigures[]): Balance {
  const ledger = ledgerSum(entries);
  const projectedAccrual = open.reduce((s, m) => s + m.accrual, 0);
  const projectedLateDeduction = open.reduce((s, m) => s + m.lateDeduction, 0);
  const used = clean(-ledgerSum(entries.filter((e) => e.type === 'leave_used' || e.type === 'reversal')));
  return {
    ledger,
    projectedAccrual,
    projectedLateDeduction,
    balance: clean(ledger + projectedAccrual - projectedLateDeduction),
    used,
  };
}

export interface MonthCloseInput {
  employeeUid: string;
  month: string;
  joiningDate: string;
  policyId: string;
  version: PolicyVersion;
  prorateFirstMonth: boolean;
  summary: DaySummary;
  /** Every ledger entry the employee has, with ids (to stay idempotent on a re-run). */
  entries: (LedgerEntry & { id: string })[];
}

export interface PlannedEntry {
  id: string;
  type: LedgerType;
  amount: number;
  reason?: string;
}

export interface MonthClosePlan {
  employeeUid: string;
  month: string;
  policyId: string;
  version: string;
  accrual: number;
  lateDeduction: number;
  leaveUsed: number;
  openingBalance: number;
  closingBalance: number;
  /** Entries still to write; empty when the month was already closed for this employee. */
  entries: PlannedEntry[];
  summary: DaySummary;
}

/**
 * What closing `month` writes for one employee: the accrual, the late deduction and, when the policy
 * caps or disables carry-forward, an adjustment for the excess. Entries that already exist are skipped,
 * so running month close twice writes nothing new.
 */
export function planMonthClose(input: MonthCloseInput): MonthClosePlan {
  const { employeeUid: uid, month, version } = input;
  const ownIds = new Set([ledgerIds.accrual(uid, month), ledgerIds.late(uid, month), ledgerIds.carry(uid, month)]);
  const existing = new Set(input.entries.map((e) => e.id));

  const accrual = monthlyAccrual(month, input.joiningDate, version, input.prorateFirstMonth);
  const late = lateDeduction(input.summary.late, version);
  const opening = ledgerSum(input.entries.filter((e) => e.month < month));
  const monthOther = input.entries.filter((e) => e.month === month && !ownIds.has(e.id));
  const leaveUsed = clean(-ledgerSum(monthOther.filter((e) => e.type === 'leave_used' || e.type === 'reversal')));

  let closing = clean(opening + accrual - late + ledgerSum(monthOther));
  let carry = 0;
  if (!version.carryForwardEnabled && closing > 0) carry = -closing;
  else if (version.maximumCarryForward !== null && closing > version.maximumCarryForward)
    carry = version.maximumCarryForward - closing;
  closing = clean(closing + carry);

  const planned: PlannedEntry[] = [
    { id: ledgerIds.accrual(uid, month), type: 'accrual', amount: accrual },
    { id: ledgerIds.late(uid, month), type: 'late_deduction', amount: clean(-late) },
  ];
  if (carry !== 0)
    planned.push({
      id: ledgerIds.carry(uid, month),
      type: 'adjustment',
      amount: carry,
      reason: version.carryForwardEnabled
        ? `Carry-forward cap of ${version.maximumCarryForward} day(s) applied at month close.`
        : 'Policy does not carry leave forward; balance reset at month close.',
    });

  return {
    employeeUid: uid,
    month,
    policyId: input.policyId,
    version: version.id,
    accrual,
    lateDeduction: late,
    leaveUsed,
    openingBalance: opening,
    closingBalance: closing,
    entries: planned.filter((e) => !existing.has(e.id)),
    summary: input.summary,
  };
}

/** The only month that may be closed next: the one after the last closed month, and never the current month. */
export function nextClosableMonth(lastClosedMonth: string, currentMonth: string, earliestMonth: string): string | null {
  const candidate = lastClosedMonth ? addMonths(lastClosedMonth, 1) : earliestMonth;
  return candidate < currentMonth ? candidate : null;
}
