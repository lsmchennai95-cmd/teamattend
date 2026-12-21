import type { DerivedLeaveDay } from '@/types';
import { evaluateMonth, summarizeDays, type AttendanceFacts, type HolidayMap } from './attendanceRules';
import {
  lateDeduction,
  ledgerSum,
  liveBalance,
  monthlyAccrual,
  openMonths,
  type Balance,
  type LedgerEntry,
  type OpenMonthFigures,
} from './ledger';
import type { OfficeConfig } from './officeSettings';
import { resolvePolicy, type Policy, type PolicyAssignment } from './policies';
import { monthOfKey } from './time';
import {
  computeTraineeLeaveCredit,
  isTraineePolicy,
  type TraineeLeaveCreditSummary,
  type TraineeLeaveRequestLike,
} from './traineeLeave';

export interface BalanceInput {
  joiningDate: string;
  employmentType: string;
  assignments: PolicyAssignment[];
  /** Every ledger entry of the employee. */
  entries: LedgerEntry[];
  policies: Policy[];
  /** Raw clock facts by date, covering at least the open months up to today. */
  attendance: ReadonlyMap<string, AttendanceFacts>;
  /** Leave portion by date (leaveDaysByDate). */
  leave: ReadonlyMap<string, number>;
  /** Full leave request rows (approved + pending) for trainee credit deduction & timeline. */
  leaveRequests?: readonly TraineeLeaveRequestLike[];
  /** Active derived leave rows (e.g. Sunday sandwich) from public.derived_leave_days. */
  derivedDays?: readonly DerivedLeaveDay[];
  /** Optional set of leave_type_ids with counts_toward_balance = false (e.g. Loss of Pay). */
  nonCountingLeaveTypeIds?: ReadonlySet<string>;
  config: OfficeConfig;
  holidays: HolidayMap;
  today: string;
}

export interface MonthFigures extends OpenMonthFigures {
  lateCount: number;
  freeLates: number;
  policyName: string | null;
}

export interface BalanceView extends Balance {
  /** Balance brought into the current month: closed ledger before it plus earlier open-month projections. */
  carriedForward: number;
  /** Open (not yet closed) months, oldest first, with projected accrual and late deduction. */
  months: MonthFigures[];
  /** The current month's figures (null before the joining month). */
  current: MonthFigures | null;
  /** Open months for which no leave policy applies (their accrual shows as 0). */
  missingPolicy: string[];
  /** Non-null when active policy is a Trainee policy using anniversary credit rules (M05N). */
  traineeCredit: TraineeLeaveCreditSummary | null;
  /** Authoritative earned total (present from RPC or derived client formula). */
  earned?: number;
  /** Authoritative current-year LOP total (present from RPC or derived client formula). */
  lopUsed?: number;
}

/**
 * Live leave balance:
 * - For Trainee policy: anniversary-based credit (`completedMonths * monthlyCredit`) minus approved+pending used days, floored at 0.
 * - For all other policies: ledger sum plus projected open-month accrual minus projected late deductions.
 */
export function computeBalance(input: BalanceInput): BalanceView {
  const current = monthOfKey(input.today);
  const currentResolved = resolvePolicy(input.assignments, input.employmentType, input.policies, current);
  const traineeMode = isTraineePolicy(currentResolved?.policy, input.employmentType);

  const months: MonthFigures[] = [];
  const missingPolicy: string[] = [];
  for (const month of openMonths(input.config.lastClosedMonth, input.joiningDate, current)) {
    const resolved = resolvePolicy(input.assignments, input.employmentType, input.policies, month);
    const days = evaluateMonth(
      { month, today: input.today, records: input.attendance, leave: input.leave, joiningDate: input.joiningDate },
      input.config,
      input.holidays,
    );
    const lateCount = summarizeDays(days).late;
    if (!resolved) missingPolicy.push(month);
    months.push({
      month,
      lateCount,
      freeLates: resolved?.version.allowedLateCount ?? 0,
      policyName: resolved?.policy.name ?? null,
      accrual: resolved
        ? monthlyAccrual(month, input.joiningDate, resolved.version, input.config.prorateFirstMonth)
        : 0,
      lateDeduction: resolved ? lateDeduction(lateCount, resolved.version) : 0,
    });
  }

  const baseBalance = liveBalance(input.entries, months);
  const before = months.filter((m) => m.month < current);
  const carriedForward =
    ledgerSum(input.entries.filter((e) => e.month < current)) +
    before.reduce((s, m) => s + m.accrual - m.lateDeduction, 0);

  if (traineeMode && currentResolved) {
    const derivedRequests: readonly TraineeLeaveRequestLike[] = input.leaveRequests
      ? input.leaveRequests
      : [
          ...Array.from(input.leave.values()).map((portion) => ({
            status: 'approved',
            duration: portion,
          })),
        ];

    const traineeCredit = computeTraineeLeaveCredit({
      joinedDate: input.joiningDate,
      today: input.today,
      monthlyCredit: currentResolved.version.monthlyLeaveCredit,
      policyName: currentResolved.policy.name,
      leaveRequests: derivedRequests,
      derivedDays: input.derivedDays,
      nonCountingLeaveTypeIds: input.nonCountingLeaveTypeIds,
    });

    return {
      ledger: baseBalance.ledger,
      projectedAccrual: traineeCredit.earned,
      projectedLateDeduction: 0,
      balance: traineeCredit.available,
      used: traineeCredit.used,
      earned: traineeCredit.earned,
      lopUsed: traineeCredit.lopUsed,
      carriedForward: Object.is(carriedForward, -0) ? 0 : carriedForward,
      months,
      current: months.find((m) => m.month === current) ?? null,
      missingPolicy,
      traineeCredit,
    };
  }

  const currentYearPrefix = `${input.today.slice(0, 4)}-`;
  const activeDerived = (input.derivedDays ?? []).filter(
    (d) => d.status === 'active' && d.chargeDate.startsWith(currentYearPrefix),
  );
  const hasDerivedTxInLedger = input.entries.some((e) => {
    const id = (e as { id?: unknown }).id;
    return typeof id === 'string' && id.startsWith('derived_');
  });
  const derivedPaidMissingFromLedger = hasDerivedTxInLedger
    ? 0
    : activeDerived.reduce((s, d) => s + (d.paidPortion || 0), 0);
  const nonTraineeLopUsed =
    activeDerived.reduce((s, d) => s + (d.lopPortion || 0), 0) +
    (input.leaveRequests ?? []).reduce((s, r) => {
      if (r.status !== 'approved' && r.status !== 'recorded') return s;
      const isExplicit =
        r.countsTowardBalance === false ||
        Boolean(r.leaveTypeId && input.nonCountingLeaveTypeIds?.has(r.leaveTypeId));
      if (r.dayDetails && r.dayDetails.length > 0) {
        return (
          s +
          r.dayDetails
            .filter((d) => d.date.startsWith(currentYearPrefix) && (isExplicit || d.isLop))
            .reduce((ds, d) => ds + d.portion, 0)
        );
      }
      if (isExplicit && (!r.startDate || r.startDate.startsWith(currentYearPrefix))) {
        return s + (r.duration || 0);
      }
      return s + (typeof r.lopDays === 'number' && (!r.startDate || r.startDate.startsWith(currentYearPrefix)) ? r.lopDays : 0);
    }, 0);

  const nonTraineeUsed = Math.round((baseBalance.used + derivedPaidMissingFromLedger) * 100) / 100;
  const nonTraineeBalance = Math.round((baseBalance.balance - derivedPaidMissingFromLedger) * 100) / 100;

  return {
    ...baseBalance,
    balance: nonTraineeBalance,
    used: nonTraineeUsed,
    earned: Math.max(0, Math.round((nonTraineeBalance + nonTraineeUsed) * 100) / 100),
    lopUsed: Math.round(nonTraineeLopUsed * 100) / 100,
    carriedForward: Object.is(carriedForward, -0) ? 0 : carriedForward,
    months,
    current: months.find((m) => m.month === current) ?? null,
    missingPolicy,
    traineeCredit: null,
  };
}
