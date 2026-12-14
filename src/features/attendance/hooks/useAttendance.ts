import { useCallback, useMemo } from 'react';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import type { WithId } from '@/services/supabase/realtime';
import { attendanceView } from '@/lib/normalize';
import type { Attendance } from '@/types';
import {
  subscribeAttendanceDay,
  subscribeEmployeeAttendanceRange,
  subscribeTeamAttendanceRange,
} from '@/services/supabase/attendance.service';

/**
 * Attendance hooks return VIEWS: status, isLate, lateMinutes and workingMinutes are recomputed from the
 * raw clock times with the office settings and holidays in force (src/lib/attendanceRules.ts). Values a
 * legacy client stored in the document are ignored.
 */
function useViews() {
  const { config, holidays } = useOfficeConfig();
  const today = useOfficeToday();
  return useCallback(
    <T extends Attendance>(row: T) => attendanceView(row, config, holidays, today),
    [config, holidays, today],
  );
}

export function useAttendanceDay(uid: string | undefined, date: string) {
  const subscribe = useCallback(
    (onData: (row: WithId<Attendance> | null) => void, onError: (e: Error) => void) =>
      subscribeAttendanceDay(uid!, date, onData, onError),
    [uid, date],
  );
  const state = useLiveQuery(uid ? subscribe : null, null);
  const view = useViews();
  const data = useMemo(() => (state.data ? view(state.data) : null), [state.data, view]);
  return { ...state, data };
}

export function useEmployeeAttendance(uid: string | undefined, first: string, last: string) {
  const subscribe = useCallback(
    (onData: (rows: WithId<Attendance>[]) => void, onError: (e: Error) => void) =>
      subscribeEmployeeAttendanceRange(uid!, first, last, onData, onError),
    [uid, first, last],
  );
  const state = useLiveQuery<WithId<Attendance>[]>(uid ? subscribe : null, []);
  const view = useViews();
  const data = useMemo(() => state.data.map(view), [state.data, view]);
  return { ...state, data };
}

export function useTeamAttendance(first: string, last: string) {
  const subscribe = useCallback(
    (onData: (rows: WithId<Attendance>[]) => void, onError: (e: Error) => void) =>
      subscribeTeamAttendanceRange(first, last, onData, onError),
    [first, last],
  );
  const state = useLiveQuery<WithId<Attendance>[]>(subscribe, []);
  const view = useViews();
  const data = useMemo(() => state.data.map(view), [state.data, view]);
  return { ...state, data };
}
