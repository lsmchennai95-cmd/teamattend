import { evaluateDay, type HolidayMap } from '@/lib/attendanceRules';
import { attendanceFacts, leaveDatesOf } from '@/lib/normalize';
import type { OfficeConfig } from '@/lib/officeSettings';
import { addDays, monthLast, weekdayOfKey } from '@/lib/time';
import type { WithId } from '@/services/supabase/realtime';
import type { Attendance, Holiday, LeaveRecord } from '@/types';

export type CalendarDotKind =
  | 'present'
  | 'late'
  | 'absent'
  | 'approved_leave'
  | 'pending_leave'
  | 'gov_holiday'
  | 'company_holiday';

export interface MobileCalendarDayEntry {
  dateKey: string;
  dayNumber: number;
  isToday: boolean;
  isFuture: boolean;
  isSunday: boolean;
  kind: 'holiday' | 'leave' | 'worked' | 'absent' | 'weekly_off' | 'future';
  dotKind: CalendarDotKind | null;
  tint: 'indigo' | 'pink' | 'teal' | null;
  summaryLabel: string;
  holiday?: { name: string; holidayType: 'government' | 'company' };
  leave?: WithId<LeaveRecord>;
  attendance?: WithId<Attendance>;
  workingMinutes: number;
  isLate: boolean;
  lateMinutes: number;
  shiftLabel: string;
}

export interface MobileCalendarOutsideCell {
  dateKey: string;
  dayNumber: number;
  inCurrentMonth: false;
}

export type MobileCalendarGridCell =
  | (MobileCalendarDayEntry & { inCurrentMonth: true })
  | MobileCalendarOutsideCell;

export interface MobileMonthCalendarModel {
  monthKey: string;
  leadingEmptyCells: number;
  days: MobileCalendarDayEntry[];
  gridCells: MobileCalendarGridCell[];
  byDate: ReadonlyMap<string, MobileCalendarDayEntry>;
  summary: { present: number; late: number; leave: number; absent: number };
  workingDays: number;
  attendancePct: number;
  monthHolidays: WithId<Holiday>[];
}

export function normalizeHolidayType(raw?: string): 'government' | 'company' {
  return raw?.trim().toLowerCase() === 'company' ? 'company' : 'government';
}

function formatShiftLabel(dateKey: string, config: OfficeConfig): string {
  const sched = config.schedule[weekdayOfKey(dateKey)];
  if (!sched || !sched.working) return 'Weekly holiday';
  return `${sched.start} – ${sched.end} IST`;
}

/**
 * Builds one YYYY-MM-DD map combining attendance, employee leave requests (approved + pending),
 * and holidays (government / company) with priority: holiday > leave > attendance status.
 */
export function buildMobileAttendanceMonthMap(params: {
  month: string;
  today: string;
  joiningDate?: string;
  attendanceRows: WithId<Attendance>[];
  leaveRows: WithId<LeaveRecord>[];
  holidayRows: WithId<Holiday>[];
  holidaysMap: HolidayMap;
  config: OfficeConfig;
}): MobileMonthCalendarModel {
  const { month, today, joiningDate, attendanceRows, leaveRows, holidayRows, holidaysMap, config } = params;
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const firstKey = `${month}-01`;
  const firstWeekday = weekdayOfKey(firstKey); // 0 = Sun, 1 = Mon ... 6 = Sat
  const leadingEmptyCells = firstWeekday === 0 ? 6 : firstWeekday - 1;

  const holidayByDate = new Map<string, { name: string; holidayType: 'government' | 'company' }>();
  for (const h of holidayRows) {
    if (h.active === false || !h.date.startsWith(`${month}-`)) continue;
    holidayByDate.set(h.date, { name: h.name || 'Holiday', holidayType: normalizeHolidayType(h.type) });
  }

  const leaveByDate = new Map<string, WithId<LeaveRecord>>();
  for (const r of leaveRows) {
    if (r.status !== 'approved' && r.status !== 'recorded' && r.status !== 'pending') continue;
    for (const d of leaveDatesOf(r)) {
      if (!d.startsWith(`${month}-`)) continue;
      const existing = leaveByDate.get(d);
      if (!existing || (existing.status === 'pending' && r.status !== 'pending')) {
        leaveByDate.set(d, r);
      }
    }
  }

  const attendanceByDate = new Map<string, WithId<Attendance>>();
  for (const a of attendanceRows) {
    if (a.attendanceDate.startsWith(`${month}-`)) {
      attendanceByDate.set(a.attendanceDate, a);
    }
  }

  const days: MobileCalendarDayEntry[] = [];
  const gridCells: MobileCalendarGridCell[] = [];
  const byDate = new Map<string, MobileCalendarDayEntry>();
  const summary = { present: 0, late: 0, leave: 0, absent: 0 };
  let workingDays = 0;

  for (let offset = leadingEmptyCells; offset >= 1; offset -= 1) {
    const prevKey = addDays(firstKey, -offset);
    gridCells.push({
      dateKey: prevKey,
      dayNumber: Number(prevKey.slice(8, 10)),
      inCurrentMonth: false,
    });
  }

  for (let i = 1; i <= daysInMonth; i += 1) {
    const dateKey = `${month}-${String(i).padStart(2, '0')}`;
    const sched = config.schedule[weekdayOfKey(dateKey)];
    const isWeeklyOff = weekdayOfKey(dateKey) === 0 || !sched?.working;
    const hasHoliday = holidayByDate.has(dateKey) || holidaysMap.has(dateKey);
    if (!isWeeklyOff && !hasHoliday) {
      workingDays += 1;
    }

    const entry = buildSingleCalendarDayEntry({
      dateKey,
      today,
      joiningDate,
      holiday: holidayByDate.get(dateKey),
      leave: leaveByDate.get(dateKey),
      att: attendanceByDate.get(dateKey),
      holidaysMap,
      config,
    });
    if (!entry.isFuture) {
      if (entry.dotKind === 'present') {
        summary.present += 1;
      } else if (entry.dotKind === 'late') {
        summary.present += 1;
        summary.late += 1;
      } else if (entry.dotKind === 'approved_leave') {
        summary.leave += 1;
      } else if (entry.dotKind === 'absent') {
        summary.absent += 1;
      }
    }

    days.push(entry);
    gridCells.push({ ...entry, inCurrentMonth: true });
    byDate.set(dateKey, entry);
  }

  const lastKey = monthLast(month);
  const trailingCount = Math.max(0, 42 - gridCells.length);
  for (let i = 1; i <= trailingCount; i += 1) {
    const nextKey = addDays(lastKey, i);
    gridCells.push({
      dateKey: nextKey,
      dayNumber: Number(nextKey.slice(8, 10)),
      inCurrentMonth: false,
    });
  }

  const monthHolidays = holidayRows
    .filter((h) => h.active !== false && h.date.startsWith(`${month}-`))
    .sort((a, b) => a.date.localeCompare(b.date));

  const attendancePct = workingDays > 0 ? Math.min(100, Math.round((summary.present / workingDays) * 100)) : 0;

  return {
    monthKey: month,
    leadingEmptyCells,
    days,
    gridCells,
    byDate,
    summary,
    workingDays,
    attendancePct,
    monthHolidays,
  };
}

function buildSingleCalendarDayEntry(params: {
  dateKey: string;
  today: string;
  joiningDate?: string;
  holiday?: { name: string; holidayType: 'government' | 'company' };
  leave?: WithId<LeaveRecord>;
  att?: WithId<Attendance>;
  holidaysMap: HolidayMap;
  config: OfficeConfig;
}): MobileCalendarDayEntry {
  const { dateKey, today, joiningDate, holiday, leave, att, holidaysMap, config } = params;
  const dayNumber = Number(dateKey.slice(8, 10));
  const isToday = dateKey === today;
  const isFuture = dateKey > today;
  const isSunday = weekdayOfKey(dateKey) === 0;
  const shiftLabel = formatShiftLabel(dateKey, config);

  const evaluated = evaluateDay(
    {
      dateKey,
      today,
      record: att ? attendanceFacts(att) : null,
      leavePortion: leave && leave.status !== 'pending' ? (leave.leaveType === 'Half Day' ? 0.5 : 1) : 0,
      joiningDate,
    },
    config,
    holidaysMap,
  );

  if (holiday) {
    const dotKind: CalendarDotKind | null = isFuture
      ? null
      : holiday.holidayType === 'company'
        ? 'company_holiday'
        : 'gov_holiday';
    return {
      dateKey,
      dayNumber,
      isToday,
      isFuture,
      isSunday,
      kind: 'holiday',
      dotKind,
      tint: holiday.holidayType === 'company' ? 'teal' : 'pink',
      summaryLabel: `${holiday.holidayType === 'company' ? 'Company' : 'Government'} holiday: ${holiday.name}`,
      holiday,
      leave,
      attendance: att,
      workingMinutes: evaluated.workingMinutes,
      isLate: false,
      lateMinutes: 0,
      shiftLabel,
    };
  }

  if (leave) {
    const isPending = leave.status === 'pending';
    return {
      dateKey,
      dayNumber,
      isToday,
      isFuture,
      isSunday,
      kind: 'leave',
      dotKind: isFuture ? null : isPending ? 'pending_leave' : 'approved_leave',
      tint: isPending ? null : 'indigo',
      summaryLabel: isPending ? 'Pending leave' : 'Approved leave',
      leave,
      attendance: att,
      workingMinutes: evaluated.workingMinutes,
      isLate: evaluated.isLate,
      lateMinutes: evaluated.lateMinutes,
      shiftLabel,
    };
  }

  if (att) {
    const late = evaluated.isLate || att.isLate;
    return {
      dateKey,
      dayNumber,
      isToday,
      isFuture,
      isSunday,
      kind: 'worked',
      dotKind: isFuture ? null : late ? 'late' : 'present',
      tint: null,
      summaryLabel: late ? 'Late' : evaluated.status ?? att.status,
      attendance: att,
      workingMinutes: evaluated.workingMinutes || att.workingMinutes,
      isLate: late,
      lateMinutes: evaluated.lateMinutes || att.lateMinutes,
      shiftLabel,
    };
  }

  if (isSunday) {
    return {
      dateKey,
      dayNumber,
      isToday,
      isFuture,
      isSunday: true,
      kind: 'weekly_off',
      dotKind: null,
      tint: null,
      summaryLabel: 'Weekly off',
      workingMinutes: 0,
      isLate: false,
      lateMinutes: 0,
      shiftLabel,
    };
  }

  if (isFuture) {
    return {
      dateKey,
      dayNumber,
      isToday,
      isFuture: true,
      isSunday: false,
      kind: 'future',
      dotKind: null,
      tint: null,
      summaryLabel: 'Scheduled',
      workingMinutes: 0,
      isLate: false,
      lateMinutes: 0,
      shiftLabel,
    };
  }

  const isAbsent = evaluated.status === 'Absent';
  return {
    dateKey,
    dayNumber,
    isToday,
    isFuture: false,
    isSunday: false,
    kind: 'absent',
    dotKind: isAbsent ? 'absent' : null,
    tint: null,
    summaryLabel: isAbsent ? 'Absent' : 'No clock-in recorded',
    workingMinutes: 0,
    isLate: false,
    lateMinutes: 0,
    shiftLabel,
  };
}

/** Computes Monday–Sunday YYYY-MM-DD bounds for the week containing `today` (IST date key). */
export function currentWeekBounds(today: string): { startKey: string; endKey: string; keys: string[] } {
  const [y, m, d] = today.split('-').map(Number);
  const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const offsetToMon = utcDay === 0 ? -6 : 1 - utcDay;
  const monMs = Date.UTC(y, m - 1, d + offsetToMon);
  const keys: string[] = [];
  for (let i = 0; i < 7; i += 1) {
    const dt = new Date(monMs + i * 86_400_000);
    keys.push(dt.toISOString().slice(0, 10));
  }
  return { startKey: keys[0], endKey: keys[6], keys };
}

/** Builds the Monday–Sunday week strip items using the same holiday > leave > attendance precedence. */
export function buildMobileWeekDays(params: {
  today: string;
  joiningDate?: string;
  attendanceRows: WithId<Attendance>[];
  leaveRows: WithId<LeaveRecord>[];
  holidayRows: WithId<Holiday>[];
  holidaysMap: HolidayMap;
  config: OfficeConfig;
}): { startKey: string; endKey: string; days: MobileCalendarDayEntry[] } {
  const { today, joiningDate, attendanceRows, leaveRows, holidayRows, holidaysMap, config } = params;
  const { startKey, endKey, keys } = currentWeekBounds(today);
  const keySet = new Set(keys);

  const holidayByDate = new Map<string, { name: string; holidayType: 'government' | 'company' }>();
  for (const h of holidayRows) {
    if (h.active === false || !keySet.has(h.date)) continue;
    holidayByDate.set(h.date, { name: h.name || 'Holiday', holidayType: normalizeHolidayType(h.type) });
  }

  const leaveByDate = new Map<string, WithId<LeaveRecord>>();
  for (const r of leaveRows) {
    if (r.status !== 'approved' && r.status !== 'recorded' && r.status !== 'pending') continue;
    for (const d of leaveDatesOf(r)) {
      if (!keySet.has(d)) continue;
      const existing = leaveByDate.get(d);
      if (!existing || (existing.status === 'pending' && r.status !== 'pending')) {
        leaveByDate.set(d, r);
      }
    }
  }

  const attendanceByDate = new Map<string, WithId<Attendance>>();
  for (const a of attendanceRows) {
    if (keySet.has(a.attendanceDate)) {
      attendanceByDate.set(a.attendanceDate, a);
    }
  }

  const days = keys.map((dateKey) =>
    buildSingleCalendarDayEntry({
      dateKey,
      today,
      joiningDate,
      holiday: holidayByDate.get(dateKey),
      leave: leaveByDate.get(dateKey),
      att: attendanceByDate.get(dateKey),
      holidaysMap,
      config,
    }),
  );

  return { startKey, endKey, days };
}
