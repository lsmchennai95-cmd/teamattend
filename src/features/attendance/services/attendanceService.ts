import { query, where } from 'firebase/firestore';
import {
  COLLECTIONS,
  collectionRef,
  docRef,
  readDoc,
  requireDb,
  subscribeToDoc,
  subscribeToQuery,
  type Unsubscribe,
  type WithId,
} from '@/lib/firebase';
import { dayType, type HolidayMap } from '@/lib/attendanceRules';
import { attendanceCorrectionOps, clockInOps, clockOutOps, commitOps } from '@/lib/firestoreWrites';
import type { OfficeConfig } from '@/lib/officeSettings';
import { istDateKey } from '@/lib/time';
import { attendanceDocId } from '@/services/attendance/lateness';
import type { Attendance, UserProfile } from '@/types';

type Rows = WithId<Attendance>[];
type OnError = (error: Error) => void;

export function subscribeAttendanceDay(
  uid: string,
  date: string,
  onData: (row: WithId<Attendance> | null) => void,
  onError: OnError,
): Unsubscribe {
  const id = attendanceDocId(uid, date);
  return subscribeToDoc<Attendance>(docRef(COLLECTIONS.attendance, id), onData, onError, `attendance/${id}`);
}

/** One employee's records in [first, last]. Uses the employeeUid+attendanceDate composite index. */
export function subscribeEmployeeAttendanceRange(
  uid: string,
  first: string,
  last: string,
  onData: (rows: Rows) => void,
  onError: OnError,
): Unsubscribe {
  const q = query(
    collectionRef(COLLECTIONS.attendance),
    where('employeeUid', '==', uid),
    where('attendanceDate', '>=', first),
    where('attendanceDate', '<=', last),
  );
  return subscribeToQuery<Attendance>(
    q,
    onData,
    onError,
    `attendance?employeeUid=${uid}&attendanceDate=[${first}..${last}]`,
  );
}

/** Team records in [first, last] (admin only by rules). */
export function subscribeTeamAttendanceRange(
  first: string,
  last: string,
  onData: (rows: Rows) => void,
  onError: OnError,
): Unsubscribe {
  const q = query(
    collectionRef(COLLECTIONS.attendance),
    where('attendanceDate', '>=', first),
    where('attendanceDate', '<=', last),
  );
  return subscribeToQuery<Attendance>(q, onData, onError, `attendance?attendanceDate=[${first}..${last}]`);
}

/** Why clock-in is unavailable today, or null when it is allowed. Mirrors the rules (Sunday, holidays). */
export function clockInBlockedReason(today: string, config: OfficeConfig, holidays: HolidayMap): string | null {
  const t = dayType(today, config, holidays);
  return t.kind === 'holiday' ? `${t.name}: no clock-in today.` : null;
}

/**
 * Clock in for today (IST). Only raw facts are written; the rules require the server time, today's IST
 * date, a working day and a fresh document, so a modified client cannot backdate or double clock-in.
 */
export async function clockIn(
  profile: Pick<UserProfile, 'uid' | 'employeeId'>,
  config: OfficeConfig,
  holidays: HolidayMap,
): Promise<void> {
  const today = istDateKey(new Date());
  const blocked = clockInBlockedReason(today, config, holidays);
  if (blocked) throw new Error(blocked);
  const id = attendanceDocId(profile.uid, today);
  const snap = await readDoc(docRef(COLLECTIONS.attendance, id), `attendance/${id}`);
  if (snap.exists()) throw new Error('You already clocked in today.');
  await commitOps(requireDb(), clockInOps(profile, today));
}

/** Clock out of today's record. Allowed once, and only on the same IST day as the clock-in. */
export async function clockOut(uid: string, attendanceDate: string): Promise<void> {
  if (attendanceDate !== istDateKey(new Date()))
    throw new Error('Clock-out closes only today’s record. Ask an administrator to correct an earlier day.');
  const id = attendanceDocId(uid, attendanceDate);
  const snap = await readDoc(docRef(COLLECTIONS.attendance, id), `attendance/${id}`);
  const row = snap.data() as Attendance | undefined;
  if (!row?.clockInAt) throw new Error('Clock in before clocking out.');
  if (row.clockOutAt) throw new Error('You already clocked out today.');
  await commitOps(requireDb(), clockOutOps(uid, attendanceDate));
}

export interface CorrectionRequest {
  employee: Pick<UserProfile, 'uid' | 'employeeId'>;
  attendanceDate: string;
  clockInAt: Date;
  clockOutAt: Date | null;
  reason: string;
}

/** Admin correction (rules: admin claim, reason ≥ 10 characters, audit log in the same batch). */
export async function correctAttendance(req: CorrectionRequest, actorUid: string): Promise<void> {
  if (req.reason.trim().length < 10) throw new Error('Give a reason of at least 10 characters.');
  if (req.clockOutAt && req.clockOutAt <= req.clockInAt) throw new Error('Clock-out must be after clock-in.');
  const id = attendanceDocId(req.employee.uid, req.attendanceDate);
  const snap = await readDoc(docRef(COLLECTIONS.attendance, id), `attendance/${id}`);
  const existing = snap.exists() ? (snap.data() as Attendance) : null;
  await commitOps(
    requireDb(),
    attendanceCorrectionOps({
      employeeUid: req.employee.uid,
      employeeId: req.employee.employeeId,
      attendanceDate: req.attendanceDate,
      existing: existing
        ? {
            clockInAt: existing.clockInAt ?? null,
            clockOutAt: existing.clockOutAt ?? null,
            corrections: existing.corrections ?? [],
          }
        : null,
      clockInAt: req.clockInAt,
      clockOutAt: req.clockOutAt,
      actorUid,
      reason: req.reason,
    }),
  );
}
