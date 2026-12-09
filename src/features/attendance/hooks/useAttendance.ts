import { useCallback } from 'react';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import type { WithId } from '@/lib/firebase';
import type { Attendance } from '@/types';
import {
  subscribeAttendanceDay,
  subscribeEmployeeAttendanceRange,
  subscribeTeamAttendanceRange,
} from '../services/attendanceService';

export function useAttendanceDay(uid: string | undefined, date: string) {
  const subscribe = useCallback(
    (onData: (row: WithId<Attendance> | null) => void, onError: (e: Error) => void) =>
      subscribeAttendanceDay(uid!, date, onData, onError),
    [uid, date],
  );
  return useLiveQuery(uid ? subscribe : null, null);
}

export function useEmployeeAttendance(uid: string | undefined, first: string, last: string) {
  const subscribe = useCallback(
    (onData: (rows: WithId<Attendance>[]) => void, onError: (e: Error) => void) =>
      subscribeEmployeeAttendanceRange(uid!, first, last, onData, onError),
    [uid, first, last],
  );
  return useLiveQuery<WithId<Attendance>[]>(uid ? subscribe : null, []);
}

export function useTeamAttendance(first: string, last: string) {
  const subscribe = useCallback(
    (onData: (rows: WithId<Attendance>[]) => void, onError: (e: Error) => void) =>
      subscribeTeamAttendanceRange(first, last, onData, onError),
    [first, last],
  );
  return useLiveQuery<WithId<Attendance>[]>(subscribe, []);
}
