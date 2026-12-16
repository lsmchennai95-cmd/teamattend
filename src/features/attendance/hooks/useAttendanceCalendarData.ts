import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { attendanceView, holidayMap } from '@/lib/normalize';
import type { OfficeConfig } from '@/lib/officeSettings';
import { monthFirst, monthLast } from '@/lib/time';
import { fetchEmployeeAttendanceRange } from '@/services/supabase/attendance.service';
import { requireSupabase, supabase } from '@/services/supabase/client';
import { fetchMyLeaveRange } from '@/services/supabase/leave.service';
import {
  clearHolidayYearCache,
  clearTamilCalendarCache,
  fetchHolidaysForYear,
  fetchTamilCalendarRange,
  type HolidayWithDbId,
} from '@/services/supabase/office-settings.service';
import type { WithId } from '@/services/supabase/realtime';
import type { Attendance, Holiday, LeaveRecord, TamilCalendarDay } from '@/types';
import { toErrorMessage } from '@/utils/errors';

const calendarInvalidationListeners = new Set<(months?: string[]) => void>();

/** Broadcasts attendance cache invalidation across mounted mobile calendar hooks (e.g. after Excel import/undo). */
export function invalidateAttendanceCalendarMonths(months?: string[]): void {
  for (const listener of calendarInvalidationListeners) {
    listener(months);
  }
}

/**
 * Fetches and caches employee attendance & leave per month (`YYYY-MM`) and approved active holidays
 * per calendar year (`YYYY`). Switching between Month / Week / Day within cached months triggers
 * zero duplicate network calls; a week spanning two months automatically loads both months.
 */
export function useAttendanceCalendarData({
  uid,
  neededMonths,
  neededYears,
  config,
  today,
  initialHolidays,
}: {
  uid: string | undefined;
  neededMonths: string[];
  neededYears: string[];
  config: OfficeConfig;
  today: string;
  initialHolidays: WithId<Holiday>[];
}) {
  const attendanceCacheRef = useRef(new Map<string, WithId<Attendance>[]>());
  const leaveCacheRef = useRef(new Map<string, WithId<LeaveRecord>[]>());
  const tamilCacheRef = useRef(new Map<string, TamilCalendarDay[]>());
  const holidayCacheRef = useRef(new Map<string, HolidayWithDbId[]>());
  const inFlightMonthsRef = useRef(new Set<string>());
  const inFlightYearsRef = useRef(new Set<string>());

  const [version, setVersion] = useState(0);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [loadingMonths, setLoadingMonths] = useState(false);
  const [loadingYears, setLoadingYears] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const monthsKey = neededMonths.join(',');
  const yearsKey = neededYears.join(',');

  // Reset per-user caches if the signed-in employee changes.
  useEffect(() => {
    attendanceCacheRef.current.clear();
    leaveCacheRef.current.clear();
    inFlightMonthsRef.current.clear();
    setVersion((v) => v + 1);
  }, [uid]);

  useEffect(() => {
    const handler = (months?: string[]) => {
      if (!months || months.length === 0) {
        attendanceCacheRef.current.clear();
      } else if (uid) {
        for (const m of months) attendanceCacheRef.current.delete(`${uid}:${m}`);
      }
      setRefreshNonce((n) => n + 1);
    };
    calendarInvalidationListeners.add(handler);
    return () => {
      calendarInvalidationListeners.delete(handler);
    };
  }, [uid]);

  // Fetch any uncached months needed by the visible view.
  useEffect(() => {
    if (!uid || neededMonths.length === 0) return;
    let active = true;

    const missing = neededMonths.filter(
      (m) =>
        (!attendanceCacheRef.current.has(`${uid}:${m}`) ||
          !leaveCacheRef.current.has(`${uid}:${m}`) ||
          !tamilCacheRef.current.has(m)) &&
        !inFlightMonthsRef.current.has(`${uid}:${m}`),
    );
    if (missing.length === 0) {
      setLoadingMonths(false);
      return;
    }

    setLoadingMonths(true);
    setError(null);

    void Promise.all(
      missing.map(async (monthKey) => {
        const cacheKey = `${uid}:${monthKey}`;
        inFlightMonthsRef.current.add(cacheKey);
        try {
          const first = monthFirst(monthKey);
          const last = monthLast(monthKey);
          const [attRows, leaveRows, tamilRows] = await Promise.all([
            fetchEmployeeAttendanceRange(uid, first, last),
            fetchMyLeaveRange(uid, first, last),
            fetchTamilCalendarRange(monthKey, first, last),
          ]);
          if (active) {
            attendanceCacheRef.current.set(cacheKey, attRows);
            leaveCacheRef.current.set(cacheKey, leaveRows);
            tamilCacheRef.current.set(monthKey, tamilRows);
          }
        } finally {
          inFlightMonthsRef.current.delete(cacheKey);
        }
      }),
    )
      .then(() => {
        if (active) {
          setLoadingMonths(false);
          setVersion((v) => v + 1);
        }
      })
      .catch((err) => {
        if (active) {
          setLoadingMonths(false);
          setError(toErrorMessage(err, 'Could not load attendance data.'));
        }
      });

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, monthsKey, refreshNonce]);

  // Fetch & cache holidays per calendar year (used by Month/Week/Day & Upcoming Holidays).
  useEffect(() => {
    if (!uid || neededYears.length === 0) return;
    let active = true;

    const missingYears = neededYears.filter(
      (yr) => !holidayCacheRef.current.has(yr) && !inFlightYearsRef.current.has(yr),
    );
    if (missingYears.length === 0) {
      setLoadingYears(false);
      return;
    }

    setLoadingYears(true);
    void Promise.all(
      missingYears.map(async (yr) => {
        inFlightYearsRef.current.add(yr);
        try {
          const rows = await fetchHolidaysForYear(yr);
          if (active) {
            holidayCacheRef.current.set(yr, rows);
          }
        } finally {
          inFlightYearsRef.current.delete(yr);
        }
      }),
    )
      .then(() => {
        if (active) {
          setLoadingYears(false);
          setVersion((v) => v + 1);
        }
      })
      .catch((err) => {
        if (active) {
          setLoadingYears(false);
          setError((prev) => prev ?? toErrorMessage(err, 'Could not load holidays.'));
        }
      });

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, yearsKey, refreshNonce]);

  // Subscribe to Realtime table updates and invalidate only cached slices on real DB changes.
  useEffect(() => {
    if (!uid) return;
    const client = requireSupabase();
    const channel = client
      .channel(`ta-att-cal-${uid}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance' }, () => {
        attendanceCacheRef.current.clear();
        setRefreshNonce((n) => n + 1);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance_corrections' }, () => {
        attendanceCacheRef.current.clear();
        setRefreshNonce((n) => n + 1);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'leave_requests' }, () => {
        leaveCacheRef.current.clear();
        setRefreshNonce((n) => n + 1);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'holidays' }, () => {
        holidayCacheRef.current.clear();
        clearHolidayYearCache();
        setRefreshNonce((n) => n + 1);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tamil_calendar_days' }, () => {
        tamilCacheRef.current.clear();
        clearTamilCalendarCache();
        setRefreshNonce((n) => n + 1);
      });
    channel.subscribe();

    return () => {
      if (supabase) void supabase.removeChannel(channel);
    };
  }, [uid]);

  const retry = useCallback(() => {
    if (uid) {
      for (const m of neededMonths) {
        attendanceCacheRef.current.delete(`${uid}:${m}`);
        leaveCacheRef.current.delete(`${uid}:${m}`);
        tamilCacheRef.current.delete(m);
        clearTamilCalendarCache(m);
      }
    }
    for (const yr of neededYears) {
      holidayCacheRef.current.delete(yr);
      clearHolidayYearCache(yr);
    }
    setError(null);
    setRefreshNonce((n) => n + 1);
  }, [uid, neededMonths, neededYears]);

  const holidayRows = useMemo(() => {
    const merged = new Map<string, HolidayWithDbId>();
    for (const yr of neededYears) {
      for (const row of holidayCacheRef.current.get(yr) ?? []) {
        merged.set(`${row.date}|${row.name}|${row.state ?? ''}`, row);
      }
    }
    if (merged.size === 0 && initialHolidays.length > 0) {
      for (const row of initialHolidays) {
        merged.set(`${row.date}|${row.name}|${row.state ?? ''}`, row as HolidayWithDbId);
      }
    }
    return [...merged.values()]
      .filter((h) => h.active !== false && h.approvalStatus !== 'pending' && h.approvalStatus !== 'rejected')
      .sort((a, b) => a.date.localeCompare(b.date));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [yearsKey, initialHolidays, version]);

  const holidaysMap = useMemo(() => holidayMap(holidayRows), [holidayRows]);

  const attendanceRows = useMemo(() => {
    if (!uid) return [];
    const byDate = new Map<string, WithId<Attendance>>();
    for (const m of neededMonths) {
      for (const row of attendanceCacheRef.current.get(`${uid}:${m}`) ?? []) {
        byDate.set(row.attendanceDate, attendanceView(row, config, holidaysMap, today));
      }
    }
    return [...byDate.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, monthsKey, config, holidaysMap, today, version]);

  const leaveRows = useMemo(() => {
    if (!uid) return [];
    const byId = new Map<string, WithId<LeaveRecord>>();
    for (const m of neededMonths) {
      for (const row of leaveCacheRef.current.get(`${uid}:${m}`) ?? []) {
        byId.set(row.id, row);
      }
    }
    return [...byId.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, monthsKey, version]);

  const tamilDaysByDate = useMemo(() => {
    const map = new Map<string, TamilCalendarDay>();
    for (const m of neededMonths) {
      for (const row of tamilCacheRef.current.get(m) ?? []) {
        if (row.active !== false && row.approvalStatus !== 'pending' && row.approvalStatus !== 'rejected') {
          map.set(row.date, row);
        }
      }
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monthsKey, version]);

  const hasCachedMonth =
    Boolean(uid) &&
    neededMonths.every(
      (m) =>
        attendanceCacheRef.current.has(`${uid}:${m}`) &&
        leaveCacheRef.current.has(`${uid}:${m}`) &&
        tamilCacheRef.current.has(m),
    );

  return {
    attendanceRows,
    leaveRows,
    holidayRows,
    holidaysMap,
    tamilDaysByDate,
    loading: (!hasCachedMonth && loadingMonths) || (holidayRows.length === 0 && loadingYears),
    error,
    retry,
  };
}
