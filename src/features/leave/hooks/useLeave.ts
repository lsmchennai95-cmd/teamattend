import { useCallback } from 'react';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import type { WithId } from '@/services/supabase/realtime';
import type { LeaveRecord, LeaveTypeOption } from '@/types';
import {
  subscribeActiveLeaveTypes,
  subscribeAllLeave,
  subscribeLeaveStartingBy,
  subscribeLeaveTypes,
  subscribeMyLeave,
  subscribeTeamLeaveBalances,
} from '@/services/supabase/leave.service';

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

export function useLeaveTypes() {
  return useLiveQuery<WithId<LeaveTypeOption>[]>(subscribeLeaveTypes, []);
}

export function useActiveLeaveTypes() {
  return useLiveQuery<WithId<LeaveTypeOption>[]>(subscribeActiveLeaveTypes, []);
}

export function useTeamLeaveBalances() {
  return useLiveQuery<Record<string, number>>(subscribeTeamLeaveBalances, {});
}
