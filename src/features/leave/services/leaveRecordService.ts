import { collection, doc, query, where } from 'firebase/firestore';
import {
  COLLECTIONS,
  collectionRef,
  docRef,
  readDoc,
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
import type { LeaveCalendar, LeaveRecord, LeaveType } from '@/types';
import { formatDate } from '@/utils/date';

type Rows = WithId<LeaveRecord>[];
type OnError = (error: Error) => void;

const normalized = (onData: (rows: Rows) => void) => (rows: Rows) => onData(rows.map(normalizeLeaveRecord));

export function subscribeMyLeave(uid: string, onData: (rows: Rows) => void, onError: OnError): Unsubscribe {
  return subscribeToQuery<LeaveRecord>(
    query(collectionRef(COLLECTIONS.leaveRecords), where('employeeUid', '==', uid)),
    normalized(onData),
    onError,
    `leaveRecords?employeeUid=${uid}`,
  );
}

/** All leave records (admin only by rules). */
export function subscribeAllLeave(onData: (rows: Rows) => void, onError: OnError): Unsubscribe {
  return subscribeToQuery<LeaveRecord>(collectionRef(COLLECTIONS.leaveRecords), normalized(onData), onError, 'leaveRecords');
}

/** Records that start on or before `date`; callers keep those ending on/after it (on leave that day). */
export function subscribeLeaveStartingBy(date: string, onData: (rows: Rows) => void, onError: OnError): Unsubscribe {
  return subscribeToQuery<LeaveRecord>(
    query(collectionRef(COLLECTIONS.leaveRecords), where('startDate', '<=', date)),
    (rows) => normalized(onData)(rows.filter((r) => r.status !== 'cancelled')),
    onError,
    `leaveRecords?startDate<=${date}`,
  );
}

/** Every date already in one employee's leave calendar (one document read). */
export async function fetchLeaveCalendarDates(uid: string): Promise<Set<string>> {
  const snap = await readDoc(docRef(COLLECTIONS.leaveCalendars, uid), `leaveCalendars/${uid}`);
  return new Set(Object.keys((snap.data() as LeaveCalendar | undefined)?.days ?? {}));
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
 * Records leave: the record, its days in the employee's leave calendar and the `leave_used` ledger entry in
 * one batch (plus an audit log when an admin records it for an employee). Duplicates and overlaps are
 * refused by the rules because a calendar day can never be changed once added; the pre-check below only
 * gives a clearer message.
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

  const conflicts = findLeaveConflicts(plan, await fetchLeaveCalendarDates(employeeUid));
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
 * Admin correction: cancels a record (reason required), releases its calendar days and reverses exactly what
 * was charged. To change dates, cancel and record the corrected leave.
 */
export async function cancelLeave(
  recordId: string,
  reason: string,
  actorUid: string,
  lastClosedMonth: string,
): Promise<void> {
  // Read the stored record: the rules release exactly its stored `dates`.
  const snap = await readDoc(docRef(COLLECTIONS.leaveRecords, recordId), `leaveRecords/${recordId}`);
  if (!snap.exists()) throw new LeaveRuleError('This leave record no longer exists.');
  const raw = snap.data() as LeaveRecord;
  const record = normalizeLeaveRecord(raw);
  if (record.status === 'cancelled') throw new LeaveRuleError('This leave is already cancelled.');
  const problem = validateLeaveReason(reason, true);
  if (problem) throw new LeaveRuleError(problem);
  assertOpenMonth(record.startDate, lastClosedMonth);
  const usedId = ledgerIds.leaveUsed(recordId);
  const used = await readDoc(docRef(COLLECTIONS.leaveTransactions, usedId), `leaveTransactions/${usedId}`);
  if (!used.exists())
    throw new LeaveRuleError(
      'This record predates the v2 ledger. Run the v2 migration (docs/DEPLOY.md) before correcting it.',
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
      dates: Array.isArray(raw.dates) ? raw.dates : [],
      usedAmount: used.get('amount') as number,
      actorUid,
      reason,
    }),
  );
}

export const sortByStartDesc = <T extends Pick<LeaveRecord, 'startDate'>>(rows: T[]): T[] =>
  rows.slice().sort((a, b) => b.startDate.localeCompare(a.startDate));

/**
 * Admin correction of a leave record's dates or type: cancel it (releasing its days and reversing its
 * charge), then record the corrected leave. These are two batches, so everything that could make the
 * second one fail (validation, reason, overlaps with OTHER leave) is checked before anything is written.
 */
export async function correctLeave(
  recordId: string,
  params: { employeeUid: string; actorUid: string; input: LeaveInput },
  ctx: LeaveContext,
): Promise<string> {
  const problem = validateLeaveReason(params.input.reason, true);
  if (problem) throw new LeaveRuleError(problem);
  const plan = previewLeave(params.input, ctx);
  const snap = await readDoc(docRef(COLLECTIONS.leaveRecords, recordId), `leaveRecords/${recordId}`);
  if (!snap.exists()) throw new LeaveRuleError('This leave record no longer exists.');
  const own = new Set((snap.data() as LeaveRecord).dates ?? []);
  const taken = new Set([...(await fetchLeaveCalendarDates(params.employeeUid))].filter((d) => !own.has(d)));
  const conflicts = findLeaveConflicts(plan, taken);
  if (conflicts.length)
    throw new LeaveRuleError(
      `Leave is already recorded on ${conflicts.map((d) => formatDate(d, 'MMM D')).join(', ')}.`,
    );
  await cancelLeave(recordId, params.input.reason, params.actorUid, ctx.config.lastClosedMonth);
  try {
    return await recordLeave({ ...params, byAdmin: true }, ctx);
  } catch (error) {
    throw new LeaveRuleError(
      `The original leave was cancelled, but the corrected entry was not saved (${error instanceof Error ? error.message : 'unknown error'}). Add it again with “Add leave”.`,
    );
  }
}
