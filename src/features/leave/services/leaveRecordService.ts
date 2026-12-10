import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import {
  COLLECTIONS,
  collectionRef,
  docRef,
  requireDb,
  subscribeToQuery,
  type Unsubscribe,
  type WithId,
} from '@/lib/firebase';
import type { HolidayMap } from '@/lib/attendanceRules';
import { commitOps, leaveCancelOps, leaveCreateOps } from '@/lib/firestoreWrites';
import { ledgerIds } from '@/lib/ledger';
import {
  assertOpenMonth,
  findLeaveConflicts,
  LeaveRuleError,
  planLeave,
  validateLeaveReason,
  type LeavePlan,
} from '@/lib/leaveRules';
import { normalizeLeaveRecord } from '@/lib/normalize';
import type { OfficeConfig } from '@/lib/officeSettings';
import type { LeaveDayMarker, LeaveRecord, LeaveType } from '@/types';
import { formatDate } from '@/utils/date';

type Rows = WithId<LeaveRecord>[];
type OnError = (error: Error) => void;

const normalized = (onData: (rows: Rows) => void) => (rows: Rows) => onData(rows.map(normalizeLeaveRecord));

export function subscribeMyLeave(uid: string, onData: (rows: Rows) => void, onError: OnError): Unsubscribe {
  return subscribeToQuery<LeaveRecord>(
    query(collectionRef(COLLECTIONS.leaveRecords), where('employeeUid', '==', uid)),
    normalized(onData),
    onError,
  );
}

/** All leave records (admin only by rules). */
export function subscribeAllLeave(onData: (rows: Rows) => void, onError: OnError): Unsubscribe {
  return subscribeToQuery<LeaveRecord>(collectionRef(COLLECTIONS.leaveRecords), normalized(onData), onError);
}

/** Records that start on or before `date`; callers keep those ending on/after it (on leave that day). */
export function subscribeLeaveStartingBy(date: string, onData: (rows: Rows) => void, onError: OnError): Unsubscribe {
  return subscribeToQuery<LeaveRecord>(
    query(collectionRef(COLLECTIONS.leaveRecords), where('startDate', '<=', date)),
    (rows) => normalized(onData)(rows.filter((r) => r.status !== 'cancelled')),
    onError,
  );
}

/** One employee's leave-day markers in [first, last] (index: leaveDays employeeUid + date). */
export async function fetchLeaveDays(uid: string, first: string, last: string): Promise<LeaveDayMarker[]> {
  const snap = await getDocs(
    query(
      collectionRef(COLLECTIONS.leaveDays),
      where('employeeUid', '==', uid),
      where('date', '>=', first),
      where('date', '<=', last),
    ),
  );
  return snap.docs.map((d) => d.data() as LeaveDayMarker);
}

export interface LeaveInput {
  type: LeaveType;
  startDate: string;
  endDate: string;
  session?: 'am' | 'pm';
  reason: string;
}

export interface LeaveContext {
  config: OfficeConfig;
  holidays: HolidayMap;
  /** Policy flag of the version in force (default true). */
  excludeHolidays: boolean;
}

/** Validates a request and returns the days it would use, or throws a readable LeaveRuleError. */
export function previewLeave(input: LeaveInput, ctx: LeaveContext): LeavePlan {
  const plan = planLeave(
    { type: input.type, startDate: input.startDate, endDate: input.endDate, excludeHolidays: ctx.excludeHolidays },
    ctx.config,
    ctx.holidays,
  );
  assertOpenMonth(plan.startDate, ctx.config.lastClosedMonth);
  return plan;
}

/**
 * Records leave: the record, one marker per day and the `leave_used` ledger entry in one batch (plus an
 * audit log when an admin records it for an employee). Duplicates and overlaps are refused by the rules
 * because markers can never be overwritten; the pre-check below only gives a clearer message.
 */
export async function recordLeave(
  params: { employeeUid: string; actorUid: string; byAdmin: boolean; input: LeaveInput },
  ctx: LeaveContext,
): Promise<string> {
  const { employeeUid, actorUid, byAdmin, input } = params;
  if (!byAdmin && !ctx.config.employeesCanRecordOwnLeave)
    throw new LeaveRuleError('Leave is recorded by your administrator.');
  const problem = validateLeaveReason(input.reason, byAdmin);
  if (problem) throw new LeaveRuleError(problem);
  const plan = previewLeave(input, ctx);

  const taken = await fetchLeaveDays(employeeUid, plan.startDate, plan.endDate);
  const conflicts = findLeaveConflicts(plan, new Set(taken.map((m) => m.date)));
  if (conflicts.length)
    throw new LeaveRuleError(
      `Leave is already recorded on ${conflicts.map((d) => formatDate(d, 'MMM D')).join(', ')}.`,
    );

  const recordId = doc(collection(requireDb(), COLLECTIONS.leaveRecords)).id;
  await commitOps(
    requireDb(),
    leaveCreateOps({
      recordId,
      employeeUid,
      actorUid,
      byAdmin,
      type: input.type,
      plan,
      session: input.session,
      reason: input.reason,
    }),
  );
  return recordId;
}

/**
 * Admin correction: cancels a record (reason required), releases its markers and reverses exactly what was
 * charged. To change dates, cancel and record the corrected leave.
 */
export async function cancelLeave(
  recordId: string,
  record: LeaveRecord,
  reason: string,
  actorUid: string,
  lastClosedMonth: string,
): Promise<void> {
  if (record.status === 'cancelled') throw new LeaveRuleError('This leave is already cancelled.');
  const problem = validateLeaveReason(reason, true);
  if (problem) throw new LeaveRuleError(problem);
  assertOpenMonth(record.startDate, lastClosedMonth);
  const used = await getDoc(docRef(COLLECTIONS.leaveTransactions, ledgerIds.leaveUsed(recordId)));
  if (!used.exists())
    throw new LeaveRuleError(
      'This record predates the v2 ledger. Run the v2 migration (docs/DEPLOY.md) before correcting it.',
    );
  const markers = await getDocs(
    query(
      collectionRef(COLLECTIONS.leaveDays),
      where('employeeUid', '==', record.employeeUid),
      where('recordId', '==', recordId),
    ),
  );
  await commitOps(
    requireDb(),
    leaveCancelOps({
      recordId,
      record: {
        employeeUid: record.employeeUid,
        startDate: record.startDate,
        endDate: record.endDate,
        duration: record.duration,
      },
      markerDates: markers.docs.map((d) => (d.data() as LeaveDayMarker).date),
      usedAmount: used.get('amount') as number,
      actorUid,
      reason,
    }),
  );
}

export const sortByStartDesc = <T extends Pick<LeaveRecord, 'startDate'>>(rows: T[]): T[] =>
  rows.slice().sort((a, b) => b.startDate.localeCompare(a.startDate));
