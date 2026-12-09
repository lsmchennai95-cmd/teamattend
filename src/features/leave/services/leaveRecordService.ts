import { addDoc, query, serverTimestamp, where } from 'firebase/firestore';
import { COLLECTIONS, collectionRef, subscribeToQuery, type Unsubscribe, type WithId } from '@/lib/firebase';
import { leaveDuration } from '@/services/leave/leaveUsage';
import type { LeaveRecord, LeaveType } from '@/types';

type Rows = WithId<LeaveRecord>[];
type OnError = (error: Error) => void;

export function subscribeMyLeave(uid: string, onData: (rows: Rows) => void, onError: OnError): Unsubscribe {
  return subscribeToQuery<LeaveRecord>(
    query(collectionRef(COLLECTIONS.leaveRecords), where('employeeUid', '==', uid)),
    onData,
    onError,
  );
}

/** All leave records (admin only by rules). */
export function subscribeAllLeave(onData: (rows: Rows) => void, onError: OnError): Unsubscribe {
  return subscribeToQuery<LeaveRecord>(collectionRef(COLLECTIONS.leaveRecords), onData, onError);
}

/** Records that start on or before `date`; callers keep those ending on/after it (on leave that day). */
export function subscribeLeaveStartingBy(date: string, onData: (rows: Rows) => void, onError: OnError): Unsubscribe {
  return subscribeToQuery<LeaveRecord>(
    query(collectionRef(COLLECTIONS.leaveRecords), where('startDate', '<=', date)),
    onData,
    onError,
  );
}

export interface LeaveInput {
  type: LeaveType;
  startDate: string;
  endDate: string;
  reason: string;
}

/** Records leave directly (no approval step). Field set matches firestore.rules. */
export async function recordLeave(uid: string, input: LeaveInput): Promise<void> {
  const endDate = input.type === 'Multiple Days' ? input.endDate : input.startDate;
  const duration = leaveDuration(input.type, input.startDate, endDate);
  await addDoc(collectionRef(COLLECTIONS.leaveRecords), {
    employeeUid: uid,
    startDate: input.startDate,
    endDate,
    leaveType: input.type,
    duration,
    reason: input.reason.trim().slice(0, 300),
    status: 'recorded',
    createdAt: serverTimestamp(),
  });
}

export const sortByStartDesc = <T extends Pick<LeaveRecord, 'startDate'>>(rows: T[]): T[] =>
  rows.slice().sort((a, b) => b.startDate.localeCompare(a.startDate));
