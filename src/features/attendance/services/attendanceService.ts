import { query, runTransaction, serverTimestamp, where, type Timestamp } from 'firebase/firestore';
import {
  COLLECTIONS,
  collectionRef,
  docRef,
  requireDb,
  subscribeToDoc,
  subscribeToQuery,
  type Unsubscribe,
  type WithId,
} from '@/lib/firebase';
import { DEFAULT_LATE_CUTOFF } from '@/lib/constants';
import { attendanceDocId, classifyClockIn, workingMinutesBetween } from '@/services/attendance/lateness';
import { officeNow, timeToMinutes } from '@/utils/date';
import type { Attendance, UserProfile } from '@/types';

type Rows = WithId<Attendance>[];
type OnError = (error: Error) => void;

export function subscribeAttendanceDay(
  uid: string,
  date: string,
  onData: (row: WithId<Attendance> | null) => void,
  onError: OnError,
): Unsubscribe {
  return subscribeToDoc<Attendance>(docRef(COLLECTIONS.attendance, attendanceDocId(uid, date)), onData, onError);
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
  return subscribeToQuery<Attendance>(q, onData, onError);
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
  return subscribeToQuery<Attendance>(q, onData, onError);
}

/**
 * Clock in for today (office timezone). A transaction on the deterministic
 * `{uid}_{date}` id prevents duplicates; the field set matches firestore.rules exactly.
 */
export async function clockIn(profile: UserProfile): Promise<void> {
  const now = officeNow();
  const date = now.format('YYYY-MM-DD');
  const { isLate, lateMinutes } = classifyClockIn(now.hour() * 60 + now.minute(), timeToMinutes(DEFAULT_LATE_CUTOFF));
  const ref = docRef(COLLECTIONS.attendance, attendanceDocId(profile.uid, date));
  await runTransaction(requireDb(), async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists()) throw new Error('You already clocked in today.');
    tx.set(ref, {
      employeeUid: profile.uid,
      employeeId: profile.employeeId,
      attendanceDate: date,
      clockInAt: serverTimestamp(),
      status: isLate ? 'Late' : 'Present',
      isLate,
      lateMinutes,
      workingMinutes: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });
}

/** Clock out of the record for `attendanceDate` (normally today). */
export async function clockOut(uid: string, attendanceDate: string): Promise<void> {
  const ref = docRef(COLLECTIONS.attendance, attendanceDocId(uid, attendanceDate));
  await runTransaction(requireDb(), async (tx) => {
    const snap = await tx.get(ref);
    const row = snap.data() as Attendance | undefined;
    if (!row?.clockInAt) throw new Error('Clock in before clocking out.');
    if (row.clockOutAt) throw new Error('You already clocked out today.');
    tx.update(ref, {
      clockOutAt: serverTimestamp(),
      workingMinutes: workingMinutesBetween((row.clockInAt as Timestamp).toDate(), new Date()),
      updatedAt: serverTimestamp(),
    });
  });
}
