import { useCallback } from 'react';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import type { WithId } from '@/lib/firebase';
import type { LeaveRecord } from '@/types';
import { subscribeAllLeave, subscribeLeaveStartingBy, subscribeMyLeave } from '../services/leaveRecordService';

type Rows = WithId<LeaveRecord>[];

export function useMyLeave(uid: string | undefined) {
  const subscribe = useCallback(
    (onData: (rows: Rows) => void, onError: (e: Error) => void) => subscribeMyLeave(uid!, onData, onError),
    [uid],
  );
  return useLiveQuery<Rows>(uid ? subscribe : null, []);
}

export function useAllLeave() {
  return useLiveQuery<Rows>(subscribeAllLeave, []);
}

/** Leave records covering `date` (admin only). */
export function useLeaveOn(date: string) {
  const subscribe = useCallback(
    (onData: (rows: Rows) => void, onError: (e: Error) => void) =>
      subscribeLeaveStartingBy(date, (rows) => onData(rows.filter((r) => (r.endDate || r.startDate) >= date)), onError),
    [date],
  );
  return useLiveQuery<Rows>(subscribe, []);
}
