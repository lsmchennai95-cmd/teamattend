import { evaluateDay, type HolidayMap } from '@/lib/attendanceRules';
import { attendanceFacts, leaveDatesOf } from '@/lib/normalize';
import type { OfficeConfig } from '@/lib/officeSettings';
import { weekdayOfKey } from '@/lib/time';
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

export interface MobileMonthCalendarModel {
  monthKey: string;
  leadingEmptyCells: number;
  days: MobileCalendarDayEntry[];
  byDate: ReadonlyMap<string, MobileCalendarDayEntry>;
  summary: { present: number; late: number; leave: number; absent: number };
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
  const byDate = new Map<string, MobileCalendarDayEntry>();
  const summary = { present: 0, late: 0, leave: 0, absent: 0 };

  for (let i = 1; i <= daysInMonth; i += 1) {
    const dateKey = `${month}-${String(i).padStart(2, '0')}`;
    const isToday = dateKey === today;
    const isFuture = dateKey > today;
    const isSunday = weekdayOfKey(dateKey) === 0;
    const shiftLabel = formatShiftLabel(dateKey, config);

    const holiday = holidayByDate.get(dateKey);
    const leave = leaveByDate.get(dateKey);
    const att = attendanceByDate.get(dateKey);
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

    let entry: MobileCalendarDayEntry;

    if (holiday) {
      const dotKind: CalendarDotKind | null = isFuture
        ? null
        : holiday.holidayType === 'company'
          ? 'company_holiday'
          : 'gov_holiday';
      entry = {
        dateKey,
        dayNumber: i,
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
    } else if (leave) {
      const isPending = leave.status === 'pending';
      if (!isFuture && !isPending) summary.leave += 1;
      entry = {
        dateKey,
        dayNumber: i,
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
    } else if (att) {
      const late = evaluated.isLate || att.isLate;
      if (!isFuture) {
        if (late) summary.late += 1;
        else summary.present += 1;
      }
      entry = {
        dateKey,
        dayNumber: i,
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
    } else if (isSunday) {
      entry = {
        dateKey,
        dayNumber: i,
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
    } else if (isFuture) {
      entry = {
        dateKey,
        dayNumber: i,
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
    } else {
      const isAbsent = evaluated.status === 'Absent';
      if (isAbsent) summary.absent += 1;
      entry = {
        dateKey,
        dayNumber: i,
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

    days.push(entry);
    byDate.set(dateKey, entry);
  }

  return { monthKey: month, leadingEmptyCells, days, byDate, summary };
}
