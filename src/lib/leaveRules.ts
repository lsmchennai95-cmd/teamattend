import type { LeaveType } from '@/types';
import { dayType, type HolidayMap } from './attendanceRules';
import type { OfficeConfig } from './officeSettings';
import { addDays, daysInclusive, eachDateKey, isDateKey, monthOfKey } from './time';

/** Mirror of server constant ALLOW_BACKDATE_DAYS in submit_leave_request(). */
export const ALLOW_BACKDATE_DAYS = 0;
export const CANCEL_REASON_MIN = 3;
export const CANCEL_REASON_MAX = 200;

/** Longest calendar span one leave record may cover (firestore.rules enforces the same limit). */
export const MAX_LEAVE_SPAN_DAYS = 31;
/** 31 calendar days always contain at least 4 Sundays, so one entry holds at most 27 leave days. */
export const MAX_LEAVE_DAYS = 27;
export const LEAVE_LIMIT_MESSAGE = `One leave entry can cover at most ${MAX_LEAVE_SPAN_DAYS} calendar days (${MAX_LEAVE_DAYS} working days). Record longer leave as two entries.`;
export const REASON_MAX = 300;
/** Admin entries and corrections need a real explanation. */
export const ADMIN_REASON_MIN = 10;

export class LeaveRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LeaveRuleError';
  }
}

export interface LeaveRequest {
  type: LeaveType;
  startDate: string;
  /** Ignored for Full Day and Half Day (single date). */
  endDate?: string;
  /** Policy flag: skip configured holidays when counting days (default true). Sundays are always skipped. */
  excludeHolidays: boolean;
}

export interface LeaveDay {
  date: string;
  portion: 1 | 0.5;
}

export interface LeavePlan {
  /** First and last leave day (a multi-day range is trimmed to its working days). */
  startDate: string;
  endDate: string;
  days: LeaveDay[];
  duration: number;
}

/**
 * Turns a leave request into the dates it uses (brief §6.6): Full = 1, Half = 0.5 on one date,
 * Multiple = working days from start to end inclusive. Rejects end before start, spans over the limit
 * and requests that use zero days.
 */
export function planLeave(req: LeaveRequest, config: OfficeConfig, holidays: HolidayMap): LeavePlan {
  if (!isDateKey(req.startDate)) throw new LeaveRuleError('Choose a valid start date.');
  const single = req.type !== 'Multiple Days';
  const end = single ? req.startDate : req.endDate;
  if (!end || !isDateKey(end)) throw new LeaveRuleError('Choose a valid end date.');
  if (end < req.startDate) throw new LeaveRuleError('End date must be on or after the start date.');
  if (daysInclusive(req.startDate, end) > MAX_LEAVE_SPAN_DAYS) throw new LeaveRuleError(LEAVE_LIMIT_MESSAGE);

  const counts = (date: string): boolean => {
    const t = dayType(date, config, holidays);
    return t.kind === 'working' || (t.reason === 'holiday' && !req.excludeHolidays);
  };
  const portion: 1 | 0.5 = req.type === 'Half Day' ? 0.5 : 1;
  const days = eachDateKey(req.startDate, end)
    .filter(counts)
    .map((date) => ({ date, portion }));

  if (days.length > MAX_LEAVE_DAYS) throw new LeaveRuleError(LEAVE_LIMIT_MESSAGE);
  if (!days.length)
    throw new LeaveRuleError(
      single ? 'That date is a Sunday or a holiday, so no leave is needed.' : 'The range contains no working days.',
    );
  return {
    startDate: days[0].date,
    endDate: days[days.length - 1].date,
    days,
    duration: days.reduce((sum, d) => sum + d.portion, 0),
  };
}

/** Dates in the plan already in the employee's leave calendar (duplicate or overlapping leave). */
export const findLeaveConflicts = (plan: LeavePlan, takenDates: ReadonlySet<string>): string[] =>
  plan.days.map((d) => d.date).filter((d) => takenDates.has(d));

/** Leave cannot be added to, or removed from, a month that is already closed into the ledger. */
export function assertOpenMonth(date: string, lastClosedMonth: string): void {
  if (lastClosedMonth && monthOfKey(date) <= lastClosedMonth)
    throw new LeaveRuleError(`${monthOfKey(date)} is closed. Fix closed months with a balance adjustment instead.`);
}

/** Validates the reason: optional for employees, at least ADMIN_REASON_MIN characters for admins. */
export function validateLeaveReason(reason: string, byAdmin: boolean): string | null {
  const text = reason.trim();
  if (text.length > REASON_MAX) return `Reason must be ${REASON_MAX} characters or fewer.`;
  if (byAdmin && text.length < ADMIN_REASON_MIN) return `Give a reason of at least ${ADMIN_REASON_MIN} characters.`;
  return null;
}

/** Validates employee backdate restriction matching server ALLOW_BACKDATE_DAYS. */
export function assertEmployeeStartDateAllowed(startDate: string, today: string, byAdmin: boolean): void {
  if (byAdmin) return;
  if (!isDateKey(startDate) || !isDateKey(today)) return;
  const minDate = addDays(today, -ALLOW_BACKDATE_DAYS);
  if (startDate < minDate) {
    throw new LeaveRuleError(
      ALLOW_BACKDATE_DAYS === 0
        ? 'Leave can only be applied from today onward.'
        : `Leave cannot be applied earlier than ${ALLOW_BACKDATE_DAYS} day(s) back.`,
    );
  }
}

export function validateCancelReason(reason: string): string | null {
  const text = reason.trim();
  if (text.length < CANCEL_REASON_MIN || text.length > CANCEL_REASON_MAX) {
    return `Cancellation reason must be between ${CANCEL_REASON_MIN} and ${CANCEL_REASON_MAX} characters.`;
  }
  return null;
}

/** Leave may only be self-cancelled while its start date is today (IST) or later. */
export function canCancelLeaveOnDate(
  record: { status: string; startDate: string },
  today: string,
): boolean {
  return record.status === 'approved' && record.startDate >= today;
}

/** True when an applied leave's start date is strictly before today (IST) and can no longer be cancelled. */
export function isPastLeaveCancelLocked(
  record: { status: string; startDate: string },
  today: string,
): boolean {
  return record.status === 'approved' && record.startDate < today;
}

export interface LopSplitPreview {
  totalDays: number;
  paidDays: number;
  lopDays: number;
  hasLop: boolean;
  balanceAfter: number | null;
}

/**
 * Mirrors server `submit_leave_request` chronological paid-then-LOP allocation:
 * consumes available paid balance first day by day, marking overflow days (or non-counted leave types) as LOP.
 */
export function previewLopSplit(params: {
  days: ReadonlyArray<{ portion: number }>;
  available: number | null;
  countsTowardBalance: boolean;
}): LopSplitPreview {
  const { days, available, countsTowardBalance } = params;
  const totalDays = Math.round(days.reduce((s, d) => s + d.portion, 0) * 100) / 100;

  if (!countsTowardBalance) {
    return {
      totalDays,
      paidDays: 0,
      lopDays: totalDays,
      hasLop: totalDays > 0,
      balanceAfter: available,
    };
  }

  if (available === null) {
    return {
      totalDays,
      paidDays: totalDays,
      lopDays: 0,
      hasLop: false,
      balanceAfter: null,
    };
  }

  let remaining = Math.max(0, Math.round(available * 100) / 100);
  let paidDays = 0;
  let lopDays = 0;

  for (const d of days) {
    if (remaining >= 0.5) {
      const paid = Math.min(d.portion, Math.floor(remaining * 2) / 2);
      const lop = Math.round((d.portion - paid) * 100) / 100;
      paidDays = Math.round((paidDays + paid) * 100) / 100;
      lopDays = Math.round((lopDays + lop) * 100) / 100;
      remaining = Math.round(Math.max(0, remaining - paid) * 100) / 100;
    } else {
      lopDays = Math.round((lopDays + d.portion) * 100) / 100;
    }
  }

  return {
    totalDays,
    paidDays,
    lopDays,
    hasLop: lopDays > 0,
    balanceAfter: remaining,
  };
}

/** Computes how many paid (non-LOP) days of a leave request return to balance on cancel. */
export function computeRefundablePaidDays(record: {
  duration: number;
  paidDays?: number;
  dayDetails?: ReadonlyArray<{ date?: string; portion: number; isLop: boolean }>;
  leaveTypeName?: string;
}): number {
  if (typeof record.paidDays === 'number' && Number.isFinite(record.paidDays)) {
    return Math.max(0, Math.round(record.paidDays * 100) / 100);
  }
  if (record.dayDetails && record.dayDetails.length > 0) {
    return Math.max(
      0,
      Math.round(record.dayDetails.filter((d) => !d.isLop).reduce((s, d) => s + d.portion, 0) * 100) / 100,
    );
  }
  if (record.leaveTypeName && /loss\s*of\s*pay|unpaid/i.test(record.leaveTypeName)) {
    return 0;
  }
  return Math.max(0, Math.round((record.duration || 0) * 100) / 100);
}
