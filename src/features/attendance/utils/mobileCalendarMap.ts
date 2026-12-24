import { evaluateDay, isShiftRuleActive, lateInfo, type HolidayMap } from '@/lib/attendanceRules';
import { attendanceFacts, leaveDatesOf } from '@/lib/normalize';
import type { OfficeConfig } from '@/lib/officeSettings';
import { addDays, monthLast, weekdayOfKey } from '@/lib/time';
import {
  COUNT_UNEXCUSED_ABSENCE_AS_LOP,
  allocateLeaveYearWithLop,
  sumLopDaysForMonth,
} from '@/lib/traineeLeave';
import type { WithId } from '@/services/supabase/realtime';
import type {
  Attendance,
  DerivedLeaveDay,
  Holiday,
  HolidayCategory,
  LeaveRecord,
  TamilCalendarDay,
} from '@/types';
import { toJsDate } from '@/utils/date';

export { COUNT_UNEXCUSED_ABSENCE_AS_LOP };

export const SANDWICH_SUNDAY_STYLES = {
  sandwich_leave: {
    background: '#F97316',
    color: '#431407',
    border: 'none',
    outlineStyle: 'none' as const,
    chipTone: 'orange' as const,
    legendLabel: 'Sandwich Sunday (leave)',
  },
  sandwich_lop: {
    background: '#FEE2E2',
    color: '#B91C1C',
    border: '2px dashed #DC2626',
    outlineStyle: 'dashed' as const,
    chipTone: 'red' as const,
    legendLabel: 'Sandwich Sunday (LOP)',
  },
} as const;

export const SANDWICH_HOLIDAY_STYLES = {
  holiday_sandwich_leave: {
    background: '#FCE7F3',
    color: '#9D174D',
    border: '2px solid #DB2777',
    outlineStyle: 'solid' as const,
    chipTone: 'pink' as const,
    markerLabel: 'Hol' as const,
    legendLabel: 'Holiday sandwich (leave)',
  },
  holiday_sandwich_lop: {
    background: '#FEE2E2',
    color: '#B91C1C',
    border: '2px dashed #DC2626',
    outlineStyle: 'dashed' as const,
    chipTone: 'red' as const,
    markerLabel: 'Hol' as const,
    legendLabel: 'Holiday sandwich (LOP)',
  },
} as const;

export type CalendarDotKind =
  | 'present'
  | 'late'
  | 'absent'
  | 'approved_leave'
  | 'pending_leave'
  | 'gov_holiday'
  | 'company_holiday'
  | 'optional_holiday';

export type CalendarCellTone =
  | 'holiday'
  | 'lop'
  | 'sandwich_leave'
  | 'sandwich_lop'
  | 'holiday_sandwich_leave'
  | 'holiday_sandwich_lop'
  | 'absent_leave'
  | 'absent_lop'
  | 'leave'
  | 'pending_leave'
  | 'late_half_day'
  | 'half_day'
  | 'half_day_lop'
  | 'half_day_present'
  | 'needs_review'
  | 'late'
  | 'present'
  | 'absent'
  | 'sunday'
  | 'future';

export type HolidayKind = 'government' | 'company' | 'optional';

export interface MobileCalendarHolidayInfo {
  name: string;
  nameTa?: string;
  holidayType: HolidayKind;
  category: HolidayCategory;
  state?: string;
  description?: string;
  sourceNotification?: string;
  isOptional: boolean;
}

export type HalfDayCellVisual = 'approved_half' | 'late_and_half' | 'half_day_present' | 'pending_half';

export interface MobileCalendarDayEntry {
  dateKey: string;
  dayNumber: number;
  isToday: boolean;
  isFuture: boolean;
  isSunday: boolean;
  kind: 'holiday' | 'leave' | 'worked' | 'absent' | 'weekly_off' | 'future';
  cellTone: CalendarCellTone;
  isLopDay: boolean;
  lopPortion: number;
  dotKind: CalendarDotKind | null;
  indicators: CalendarDotKind[];
  tint: 'indigo' | 'pink' | 'teal' | 'amber' | null;
  halfDayVisual?: HalfDayCellVisual | null;
  leaveSessionLabel?: string;
  summaryLabel: string;
  holiday?: MobileCalendarHolidayInfo;
  leave?: WithId<LeaveRecord>;
  derivedCharge?: WithId<DerivedLeaveDay>;
  linkedDerivedCharges?: WithId<DerivedLeaveDay>[];
  relatedLeaves?: WithId<LeaveRecord>[];
  attendance?: WithId<Attendance>;
  workingMinutes: number;
  isLate: boolean;
  lateMinutes: number;
  shiftLabel: string;
  paidLeavePortion?: number;
  breakMinutes?: number;
  earlyCheckInMinutes?: number;
  isEarlyLeave?: boolean;
  clampedStartMinute?: number;
  clampedEndMinute?: number;
  needsReview?: boolean;
  shiftTargetMinutes?: number;
}

export interface MobileCalendarOutsideCell {
  dateKey: string;
  dayNumber: number;
  inCurrentMonth: false;
}

export type MobileCalendarGridCell =
  | (MobileCalendarDayEntry & { inCurrentMonth: true })
  | MobileCalendarOutsideCell;

export interface CalendarCellPresentation {
  isOutside: boolean;
  toneClass: string;
  showSundayMarker: boolean;
}

/**
 * Pure presentation helper for calendar grid cells (M06K):
 * - Outside-month days stay plain faded grey (`is-outside`), never Sunday grey.
 * - Plain in-month Sundays use disabled grey (`#F1F2F7` / `#C3C8D6`, `is-cell-sunday`).
 * - Sundays with another status keep a small "Sun" marker under the date; charged holidays use getCalendarCellMarker -> "Hol".
 */
export function getCalendarCellPresentation(cell: MobileCalendarGridCell): CalendarCellPresentation {
  if (!cell.inCurrentMonth) {
    return {
      isOutside: true,
      toneClass: 'is-outside',
      showSundayMarker: false,
    };
  }
  const isHolidaySandwich =
    cell.cellTone === 'holiday_sandwich_leave' || cell.cellTone === 'holiday_sandwich_lop';
  return {
    isOutside: false,
    toneClass: `is-cell-${cell.cellTone}`,
    showSundayMarker: !isHolidaySandwich && cell.isSunday && cell.cellTone !== 'sunday',
  };
}

export function getCalendarCellMarker(cell: MobileCalendarGridCell): 'Sun' | 'Hol' | null {
  if (!cell.inCurrentMonth) return null;
  if (cell.cellTone === 'holiday_sandwich_leave' || cell.cellTone === 'holiday_sandwich_lop') {
    return 'Hol';
  }
  if (cell.isSunday && cell.cellTone !== 'sunday') {
    return 'Sun';
  }
  return null;
}

export interface MonthlyAttendanceSummaryResult {
  monthKey: string;
  workingDays: number;
  summary: { present: number; late: number; leave: number; absent: number; halfDay: number };
  lopDays: number;
  attendancePct: number;
  halfDayDates: string[];
}

export interface MobileMonthCalendarModel extends MonthlyAttendanceSummaryResult {
  leadingEmptyCells: number;
  days: MobileCalendarDayEntry[];
  gridCells: MobileCalendarGridCell[];
  byDate: ReadonlyMap<string, MobileCalendarDayEntry>;
  monthHolidays: WithId<Holiday>[];
}

export function normalizeHolidayType(raw?: string, category?: HolidayCategory, isOptional?: boolean): HolidayKind {
  const cat = category?.trim().toLowerCase();
  const typ = raw?.trim().toLowerCase();
  if (isOptional || cat === 'optional' || cat === 'religious' || typ === 'optional') {
    return 'optional';
  }
  if (cat === 'company' || typ === 'company') {
    return 'company';
  }
  return 'government';
}

function toHolidayCategory(h: Partial<Holiday>): HolidayCategory {
  if (h.category) return h.category;
  if (h.isOptional) return 'optional';
  if (h.type?.trim().toLowerCase() === 'company') return 'company';
  return 'state';
}

function isApprovedActiveHoliday(h: Partial<Holiday>): boolean {
  return (
    h.active !== false &&
    h.approvalStatus !== 'pending' &&
    h.approvalStatus !== 'rejected'
  );
}

function formatShiftLabel(dateKey: string, config: OfficeConfig): string {
  const sched = config.schedule[weekdayOfKey(dateKey)];
  if (!sched || !sched.working) return 'Weekly holiday';
  return `${sched.start} – ${sched.end} IST`;
}

function indexHolidayMap(holidayRows: WithId<Holiday>[]): Map<string, MobileCalendarHolidayInfo> {
  const map = new Map<string, MobileCalendarHolidayInfo>();
  for (const h of holidayRows) {
    if (!h.date || !isApprovedActiveHoliday(h)) continue;
    const category = toHolidayCategory(h);
    const isOptional = Boolean(h.isOptional || category === 'optional');
    const holidayType = normalizeHolidayType(h.type, category, isOptional);
    map.set(h.date, {
      name: h.name || 'Holiday',
      nameTa: h.nameTa || undefined,
      holidayType,
      category,
      state: h.state,
      description: h.description,
      sourceNotification: h.sourceNotification,
      isOptional,
    });
  }
  return map;
}

function indexLeaveMap(leaveRows: WithId<LeaveRecord>[]): Map<string, WithId<LeaveRecord>> {
  const map = new Map<string, WithId<LeaveRecord>>();
  for (const r of leaveRows) {
    if (r.status !== 'approved' && r.status !== 'recorded' && r.status !== 'pending') continue;
    for (const d of leaveDatesOf(r)) {
      const existing = map.get(d);
      if (!existing || (existing.status === 'pending' && r.status !== 'pending')) {
        map.set(d, r);
      }
    }
  }
  return map;
}

function indexAttendanceMap(attendanceRows: WithId<Attendance>[]): Map<string, WithId<Attendance>> {
  const map = new Map<string, WithId<Attendance>>();
  for (const a of attendanceRows) {
    map.set(a.attendanceDate, a);
  }
  return map;
}

function indexApprovedLeavePortionMap(leaveRows: WithId<LeaveRecord>[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const r of leaveRows) {
    if (r.status !== 'approved' && r.status !== 'recorded') continue;
    const portion = r.leaveType === 'Half Day' ? 0.5 : 1;
    for (const d of leaveDatesOf(r)) {
      map.set(d, Math.min(1, (map.get(d) ?? 0) + portion));
    }
  }
  return map;
}

const ATTENDED_STATUSES: ReadonlySet<string> = new Set([
  'Present',
  'Late',
  'Half Day',
  'Incomplete',
  'In Progress',
]);

function indexPaidLeavePortionFallback(
  leaveRows: readonly WithId<LeaveRecord>[],
  derivedDays: readonly WithId<DerivedLeaveDay>[],
  nonCountingLeaveTypeIds?: ReadonlySet<string>,
): Map<string, number> {
  const map = new Map<string, number>();
  for (const r of leaveRows) {
    if (r.status !== 'approved' && r.status !== 'recorded') continue;
    const isExplicitLop =
      Boolean(r.leaveTypeId && nonCountingLeaveTypeIds?.has(r.leaveTypeId)) ||
      (typeof r.leaveTypeName === 'string' && /loss\s*of\s*pay|unpaid/i.test(r.leaveTypeName));
    if (isExplicitLop) continue;
    if (r.dayDetails && r.dayDetails.length > 0) {
      for (const d of r.dayDetails) {
        if (d.isLop) continue;
        map.set(d.date, Math.min(1, Math.round(((map.get(d.date) ?? 0) + d.portion) * 100) / 100));
      }
      continue;
    }
    const portion = r.leaveType === 'Half Day' ? 0.5 : 1;
    for (const d of leaveDatesOf(r)) {
      map.set(d, Math.min(1, Math.round(((map.get(d) ?? 0) + portion) * 100) / 100));
    }
  }
  for (const d of derivedDays) {
    if (d.status !== 'active' || d.paidPortion <= 0) continue;
    map.set(d.chargeDate, Math.round(((map.get(d.chargeDate) ?? 0) + d.paidPortion) * 100) / 100);
  }
  return map;
}

function computeMonthlySummaryFromMaps(params: {
  month: string;
  today: string;
  joiningDate?: string;
  daysInMonth: number;
  holidayByDate: ReadonlyMap<string, MobileCalendarHolidayInfo>;
  holidaysMap: HolidayMap;
  attendanceByDate: ReadonlyMap<string, WithId<Attendance>>;
  approvedLeaveByDate: ReadonlyMap<string, number>;
  paidLeaveByDate: ReadonlyMap<string, number>;
  derivedByDate: ReadonlyMap<string, WithId<DerivedLeaveDay>>;
  lopDays: number;
  config: OfficeConfig;
}): MonthlyAttendanceSummaryResult {
  const {
    month,
    today,
    joiningDate,
    daysInMonth,
    holidayByDate,
    holidaysMap,
    attendanceByDate,
    approvedLeaveByDate,
    paidLeaveByDate,
    derivedByDate,
    lopDays,
    config,
  } = params;

  let workingDays = 0;
  const summary = { present: 0, late: 0, leave: 0, absent: 0, halfDay: 0 };
  const halfDayDates: string[] = [];

  for (let i = 1; i <= daysInMonth; i += 1) {
    const dateKey = `${month}-${String(i).padStart(2, '0')}`;
    const weekday = weekdayOfKey(dateKey);
    const sched = config.schedule[weekday];
    const isWeeklyOff = weekday === 0 || !sched?.working;
    const hInfo = holidayByDate.get(dateKey);
    const hasMandatoryHoliday = Boolean((hInfo && !hInfo.isOptional) || holidaysMap.has(dateKey));
    const isOffDay = isWeeklyOff || hasMandatoryHoliday;

    if (isOffDay) {
      // Sundays / weekly off days and approved mandatory holidays are "Off" days: excluded from workingDays & absent,
      // EXCEPT active derived sandwich paid portions (e.g. Sunday sandwich) count toward paid leave days.
      const derived = derivedByDate.get(dateKey);
      if (derived && derived.status === 'active' && derived.paidPortion > 0) {
        summary.leave += derived.paidPortion;
      }
      continue;
    }

    workingDays += 1;

    const approvedLeavePortion = approvedLeaveByDate.get(dateKey) ?? 0;
    const paidLeavePortion = paidLeaveByDate.get(dateKey) ?? 0;
    if (paidLeavePortion > 0) {
      summary.leave += paidLeavePortion;
    }

    // Present, Late, and Absent never count future days.
    if (dateKey > today) {
      continue;
    }

    if (approvedLeavePortion >= 1) {
      continue;
    }

    const rawAtt = attendanceByDate.get(dateKey);
    const workedAtt = rawAtt && rawAtt.clockInAt ? rawAtt : undefined;
    const derived = derivedByDate.get(dateKey);

    if (workedAtt) {
      const evaluated = evaluateDay(
        {
          dateKey,
          today,
          record: attendanceFacts(workedAtt),
          leavePortion: approvedLeavePortion,
          joiningDate,
        },
        config,
        holidaysMap,
      );
      const isNeedsReview =
        evaluated.status === 'Needs review' || workedAtt.status === 'Needs review';
      if (isNeedsReview) {
        // Needs review days are excluded from Present until admin reviews them.
        continue;
      }
      const shiftActive = isShiftRuleActive(dateKey, config);
      const isHalfDay =
        shiftActive &&
        (approvedLeavePortion > 0 ||
          evaluated.status === 'Half Day' ||
          workedAtt.status === 'Half Day' ||
          (derived?.status === 'active' && derived.chargeKind === 'auto_half_day'));
      if (isHalfDay) {
        summary.present += 0.5;
        summary.halfDay += 1;
        halfDayDates.push(dateKey);
      } else if (evaluated.status && ATTENDED_STATUSES.has(evaluated.status)) {
        summary.present += 1;
        const isLateDay = approvedLeavePortion > 0 ? false : evaluated.isLate || Boolean(workedAtt.isLate);
        if (isLateDay) {
          summary.late += 1;
        }
      }
      continue;
    }

    if (approvedLeavePortion === 0 && dateKey < today && (!joiningDate || dateKey >= joiningDate)) {
      summary.absent += 1;
    }
  }

  summary.present = Math.round(summary.present * 100) / 100;
  summary.leave = Math.round(summary.leave * 100) / 100;
  const attendancePct = workingDays > 0 ? Math.min(100, Math.round((summary.present / workingDays) * 100)) : 0;

  return {
    monthKey: month,
    workingDays,
    summary,
    lopDays,
    attendancePct,
    halfDayDates,
  };
}

export interface WeeklyAttendanceOverview {
  present: number;
  late: number;
  absent: number;
  leave: number;
  holiday: number;
}

function fallbackDayPaidLeavePortion(d: MobileCalendarDayEntry): number {
  const isMandatoryOff = d.isSunday || (d.kind === 'holiday' && !d.holiday?.isOptional);
  if (isMandatoryOff) {
    if (d.derivedCharge) {
      return d.derivedCharge.status === 'active' && d.derivedCharge.paidPortion > 0
        ? d.derivedCharge.paidPortion
        : 0;
    }
    if (d.cellTone === 'holiday_sandwich_leave' || d.cellTone === 'sandwich_leave') {
      return 1;
    }
    return 0;
  }

  if (d.cellTone === 'lop' || d.cellTone === 'sandwich_lop' || d.cellTone === 'holiday_sandwich_lop') {
    return 0;
  }

  let total = 0;
  if (d.leave && (d.leave.status === 'approved' || d.leave.status === 'recorded')) {
    const reqPortion = d.leave.leaveType === 'Half Day' || d.leave.duration === 0.5 ? 0.5 : 1;
    total += Math.max(0, reqPortion - d.lopPortion);
  } else if (d.dotKind === 'approved_leave' && !d.isLopDay) {
    total += d.halfDayVisual ? 0.5 : 1;
  }

  if (d.derivedCharge && d.derivedCharge.status === 'active' && d.derivedCharge.paidPortion > 0) {
    total += d.derivedCharge.paidPortion;
  }

  return Math.round(total * 100) / 100;
}

/**
 * Aggregates Weekly overview counts using the exact same counting rules as
 * `computeMonthlyAttendanceSummary` / "This Month Summary":
 * - Any paid portion from requested leave or active derived charge (holiday sandwich,
 *   sunday sandwich, late penalty) adds to `leave` even on upcoming days in the period.
 * - A LOP-charged day (paid portion = 0, e.g. holiday_sandwich_lop / sunday_sandwich_lop / lop)
 *   never counts as Leave.
 * - Off days (Sundays and mandatory holidays) never count as present, late, or absent.
 */
export function computeWeeklyAttendanceOverview(
  days: readonly MobileCalendarDayEntry[],
): WeeklyAttendanceOverview {
  const acc: WeeklyAttendanceOverview = {
    present: 0,
    late: 0,
    absent: 0,
    leave: 0,
    holiday: 0,
  };

  for (const d of days) {
    if (d.kind === 'holiday') {
      acc.holiday += 1;
    }

    const paidLeave =
      typeof d.paidLeavePortion === 'number' ? d.paidLeavePortion : fallbackDayPaidLeavePortion(d);
    if (paidLeave > 0) {
      acc.leave += paidLeave;
    }

    const isOffDay = d.isSunday || (d.kind === 'holiday' && !d.holiday?.isOptional);
    if (isOffDay || d.isFuture) {
      continue;
    }

    const approvedLeavePortion =
      d.leave && (d.leave.status === 'approved' || d.leave.status === 'recorded')
        ? d.leave.leaveType === 'Half Day' || d.leave.duration === 0.5
          ? 0.5
          : 1
        : 0;

    if (approvedLeavePortion >= 1) {
      continue;
    }

    const hasWorked =
      d.kind === 'worked'
        ? d.attendance
          ? Boolean(d.attendance.clockInAt)
          : true
        : d.dotKind === 'present' || d.dotKind === 'late';

    if (hasWorked) {
      acc.present += 1;
      const isLateDay =
        approvedLeavePortion > 0 ? false : d.dotKind === 'late' || d.isLate || Boolean(d.attendance?.isLate);
      if (isLateDay) {
        acc.late += 1;
      }
      continue;
    }

    if (approvedLeavePortion === 0 && !d.isToday && d.dotKind === 'absent') {
      acc.absent += 1;
    }
  }

  acc.leave = Math.round(acc.leave * 100) / 100;
  return acc;
}

function collectOffDatesForLop(params: {
  leaveRows: readonly WithId<LeaveRecord>[];
  holidayByDate: ReadonlyMap<string, MobileCalendarHolidayInfo>;
  holidaysMap: HolidayMap;
  config: OfficeConfig;
}): Set<string> {
  const { leaveRows, holidayByDate, holidaysMap, config } = params;
  const off = new Set<string>();
  const markIfOff = (dateKey: string) => {
    const weekday = weekdayOfKey(dateKey);
    const sched = config.schedule[weekday];
    const hInfo = holidayByDate.get(dateKey);
    const isWeeklyOff = weekday === 0 || !sched?.working;
    const hasMandatoryHoliday = Boolean((hInfo && !hInfo.isOptional) || holidaysMap.has(dateKey));
    if (isWeeklyOff || hasMandatoryHoliday) off.add(dateKey);
  };
  for (const r of leaveRows) {
    for (const d of leaveDatesOf(r)) markIfOff(d);
  }
  return off;
}

function collectUnexcusedAbsentDatesInMonth(params: {
  month: string;
  today: string;
  joiningDate?: string;
  holidayByDate: ReadonlyMap<string, MobileCalendarHolidayInfo>;
  holidaysMap: HolidayMap;
  attendanceByDate: ReadonlyMap<string, WithId<Attendance>>;
  leaveByDate: ReadonlyMap<string, WithId<LeaveRecord>>;
  config: OfficeConfig;
}): string[] {
  const { month, today, joiningDate, holidayByDate, holidaysMap, attendanceByDate, leaveByDate, config } = params;
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const out: string[] = [];
  for (let i = 1; i <= daysInMonth; i += 1) {
    const dateKey = `${month}-${String(i).padStart(2, '0')}`;
    if (dateKey >= today) continue;
    if (joiningDate && dateKey < joiningDate) continue;
    const weekday = weekdayOfKey(dateKey);
    const sched = config.schedule[weekday];
    if (weekday === 0 || !sched?.working) continue;
    const hInfo = holidayByDate.get(dateKey);
    if ((hInfo && !hInfo.isOptional) || holidaysMap.has(dateKey)) continue;
    const att = attendanceByDate.get(dateKey);
    if (att && att.clockInAt) continue;
    const lv = leaveByDate.get(dateKey);
    if (lv && lv.status !== 'pending') continue;
    out.push(dateKey);
  }
  return out;
}

function computeYearLeaveAllocation(params: {
  year: number;
  month?: string;
  today: string;
  joiningDate?: string;
  earnedBalance?: number | null;
  leaveRows: readonly WithId<LeaveRecord>[];
  derivedDays?: readonly WithId<DerivedLeaveDay>[];
  nonCountingLeaveTypeIds?: ReadonlySet<string>;
  holidayByDate: ReadonlyMap<string, MobileCalendarHolidayInfo>;
  holidaysMap: HolidayMap;
  attendanceByDate: ReadonlyMap<string, WithId<Attendance>>;
  leaveByDate: ReadonlyMap<string, WithId<LeaveRecord>>;
  config: OfficeConfig;
}): { lopByDate: Map<string, number>; paidByDate: Map<string, number> } {
  const {
    year,
    month,
    today,
    joiningDate,
    earnedBalance,
    leaveRows,
    derivedDays = [],
    nonCountingLeaveTypeIds,
    holidayByDate,
    holidaysMap,
    attendanceByDate,
    leaveByDate,
    config,
  } = params;

  const offDates = collectOffDatesForLop({ leaveRows, holidayByDate, holidaysMap, config });
  const unexcusedAbsentDates =
    COUNT_UNEXCUSED_ABSENCE_AS_LOP && month
      ? collectUnexcusedAbsentDatesInMonth({
          month,
          today,
          joiningDate,
          holidayByDate,
          holidaysMap,
          attendanceByDate,
          leaveByDate,
          config,
        })
      : undefined;

  if (earnedBalance !== undefined && earnedBalance !== null) {
    const alloc = allocateLeaveYearWithLop({
      year,
      earnedBalance,
      leaveRequests: leaveRows,
      derivedDays,
      nonCountingLeaveTypeIds,
      offDates,
      unexcusedAbsentDates,
    });
    return { lopByDate: alloc.lopByDate, paidByDate: alloc.paidByDate };
  }

  // Fallback when balance isn't loaded yet: still recognize explicit Loss of Pay leave types and DB dayDetails/derived LOP.
  const fallback = new Map<string, number>();
  const prefix = `${year}-`;
  for (const r of leaveRows) {
    if (r.status !== 'approved' && r.status !== 'recorded' && r.status !== 'pending') continue;
    const explicitLop =
      Boolean(r.leaveTypeId && nonCountingLeaveTypeIds?.has(r.leaveTypeId)) ||
      (typeof r.leaveTypeName === 'string' && /loss\s*of\s*pay|unpaid/i.test(r.leaveTypeName));
    if (r.dayDetails && r.dayDetails.length > 0) {
      for (const detail of r.dayDetails) {
        if (!detail.date.startsWith(prefix) || offDates.has(detail.date)) continue;
        if (explicitLop || detail.isLop) {
          fallback.set(detail.date, Math.round(((fallback.get(detail.date) ?? 0) + detail.portion) * 100) / 100);
        }
      }
      continue;
    }
    if (!explicitLop) continue;
    const portion = r.leaveType === 'Half Day' || r.duration === 0.5 ? 0.5 : 1;
    for (const d of leaveDatesOf(r)) {
      if (!d.startsWith(prefix) || offDates.has(d)) continue;
      fallback.set(d, Math.round(((fallback.get(d) ?? 0) + portion) * 100) / 100);
    }
  }
  for (const d of derivedDays) {
    if (d.status !== 'active' || !d.chargeDate.startsWith(prefix) || d.lopPortion <= 0) continue;
    fallback.set(d.chargeDate, Math.round(((fallback.get(d.chargeDate) ?? 0) + d.lopPortion) * 100) / 100);
  }
  return {
    lopByDate: fallback,
    paidByDate: indexPaidLeavePortionFallback(leaveRows, derivedDays, nonCountingLeaveTypeIds),
  };
}

/**
 * Shared IST month counting function for mobile Month stat cards, This Month Summary card,
 * and attendance percentage.
 */
export function computeMonthlyAttendanceSummary(params: {
  month: string;
  today: string;
  joiningDate?: string;
  attendanceRows: WithId<Attendance>[];
  leaveRows: WithId<LeaveRecord>[];
  allLeaveRows?: WithId<LeaveRecord>[];
  derivedDays?: WithId<DerivedLeaveDay>[];
  earnedBalance?: number | null;
  nonCountingLeaveTypeIds?: ReadonlySet<string>;
  holidayRows: WithId<Holiday>[];
  holidaysMap: HolidayMap;
  config: OfficeConfig;
}): MonthlyAttendanceSummaryResult {
  const {
    month,
    today,
    joiningDate,
    attendanceRows,
    leaveRows,
    allLeaveRows,
    derivedDays = [],
    earnedBalance,
    nonCountingLeaveTypeIds,
    holidayRows,
    holidaysMap,
    config,
  } = params;
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const holidayByDate = indexHolidayMap(holidayRows);
  const attendanceByDate = indexAttendanceMap(attendanceRows);
  const leaveByDate = indexLeaveMap(leaveRows);
  const derivedByDate = indexDerivedMap(derivedDays);
  const { lopByDate, paidByDate } = computeYearLeaveAllocation({
    year: y,
    month,
    today,
    joiningDate,
    earnedBalance,
    leaveRows: allLeaveRows ?? leaveRows,
    derivedDays,
    nonCountingLeaveTypeIds,
    holidayByDate,
    holidaysMap,
    attendanceByDate,
    leaveByDate,
    config,
  });

  return computeMonthlySummaryFromMaps({
    month,
    today,
    joiningDate,
    daysInMonth,
    holidayByDate,
    holidaysMap,
    attendanceByDate,
    approvedLeaveByDate: indexApprovedLeavePortionMap(leaveRows),
    paidLeaveByDate: paidByDate,
    derivedByDate,
    lopDays: sumLopDaysForMonth(lopByDate, month),
    config,
  });
}

type RawMobileCalendarDayEntry = Omit<MobileCalendarDayEntry, 'cellTone' | 'isLopDay' | 'lopPortion'>;

/**
 * Priority when several states apply:
 * Holiday > LOP > Full leave > Late + half day leave > Present + half day leave > Half day present only > Late > Present.
 */
function resolveCellTone(raw: RawMobileCalendarDayEntry, rawLopPortion: number): {
  cellTone: CalendarCellTone;
  isLopDay: boolean;
  lopPortion: number;
} {
  if (raw.derivedCharge && raw.derivedCharge.status === 'active') {
    const dc = raw.derivedCharge;
    if (dc.chargeKind === 'holiday_sandwich') {
      if (dc.lopPortion > 0) {
        return { cellTone: 'holiday_sandwich_lop', isLopDay: true, lopPortion: dc.lopPortion };
      }
      return { cellTone: 'holiday_sandwich_leave', isLopDay: false, lopPortion: 0 };
    }
    if (dc.chargeKind === 'sunday_sandwich') {
      if (dc.lopPortion > 0) {
        return { cellTone: 'sandwich_lop', isLopDay: true, lopPortion: dc.lopPortion };
      }
      return { cellTone: 'sandwich_leave', isLopDay: false, lopPortion: 0 };
    }
    if (dc.chargeKind === 'absent_leave') {
      if (dc.lopPortion > 0) {
        return { cellTone: 'absent_lop', isLopDay: true, lopPortion: dc.lopPortion };
      }
      return { cellTone: 'absent_leave', isLopDay: false, lopPortion: 0 };
    }
    if (dc.chargeKind === 'auto_half_day') {
      if (dc.lopPortion > 0) {
        return { cellTone: 'half_day_lop', isLopDay: true, lopPortion: dc.lopPortion };
      }
      return { cellTone: 'half_day', isLopDay: false, lopPortion: 0 };
    }
  }
  if (raw.needsReview || raw.attendance?.status === 'Needs review') {
    return { cellTone: 'needs_review', isLopDay: false, lopPortion: 0 };
  }
  if (raw.holiday) {
    return { cellTone: 'holiday', isLopDay: false, lopPortion: 0 };
  }
  if (rawLopPortion > 0) {
    if (raw.halfDayVisual === 'half_day_present' || raw.halfDayVisual === 'approved_half' || raw.halfDayVisual === 'late_and_half') {
      return { cellTone: 'half_day_lop', isLopDay: true, lopPortion: rawLopPortion };
    }
    return { cellTone: 'lop', isLopDay: true, lopPortion: rawLopPortion };
  }
  if (raw.kind === 'leave' && raw.leave && !raw.halfDayVisual) {
    return {
      cellTone: raw.leave.status === 'pending' ? 'pending_leave' : 'leave',
      isLopDay: false,
      lopPortion: 0,
    };
  }
  if (raw.halfDayVisual === 'late_and_half') {
    return { cellTone: 'late_half_day', isLopDay: false, lopPortion: 0 };
  }
  if (raw.halfDayVisual === 'approved_half') {
    return { cellTone: 'half_day', isLopDay: false, lopPortion: 0 };
  }
  if (raw.halfDayVisual === 'half_day_present') {
    return { cellTone: 'half_day_present', isLopDay: false, lopPortion: 0 };
  }
  if (raw.halfDayVisual === 'pending_half') {
    const worked = Boolean(raw.attendance && raw.attendance.clockInAt);
    return {
      cellTone: worked ? (raw.isLate ? 'late' : 'present') : 'pending_leave',
      isLopDay: false,
      lopPortion: 0,
    };
  }
  if (raw.kind === 'worked') {
    return {
      cellTone: raw.isLate ? 'late' : 'present',
      isLopDay: false,
      lopPortion: 0,
    };
  }
  if (raw.isSunday || raw.kind === 'weekly_off') {
    return { cellTone: 'sunday', isLopDay: false, lopPortion: 0 };
  }
  if (raw.kind === 'absent' && raw.dotKind === 'absent') {
    return { cellTone: 'absent', isLopDay: false, lopPortion: 0 };
  }
  return { cellTone: 'future', isLopDay: false, lopPortion: 0 };
}

function withResolvedCellVisual(raw: RawMobileCalendarDayEntry, rawLopPortion: number): MobileCalendarDayEntry {
  const resolved = resolveCellTone(raw, rawLopPortion);
  return {
    ...raw,
    ...resolved,
  };
}

function buildRawCalendarDayEntry(params: {
  dateKey: string;
  today: string;
  joiningDate?: string;
  holiday?: MobileCalendarHolidayInfo;
  leave?: WithId<LeaveRecord>;
  derivedCharge?: WithId<DerivedLeaveDay>;
  linkedDerivedCharges?: WithId<DerivedLeaveDay>[];
  relatedLeaves?: WithId<LeaveRecord>[];
  att?: WithId<Attendance>;
  holidaysMap: HolidayMap;
  config: OfficeConfig;
}): RawMobileCalendarDayEntry {
  const {
    dateKey,
    today,
    joiningDate,
    holiday,
    leave,
    derivedCharge,
    linkedDerivedCharges,
    relatedLeaves,
    att,
    holidaysMap,
    config,
  } = params;
  const workedAtt = att && att.clockInAt ? att : undefined;
  const dayNumber = Number(dateKey.slice(8, 10));
  const isToday = dateKey === today;
  const isFuture = dateKey > today;
  const isSunday = weekdayOfKey(dateKey) === 0;
  const shiftLabel = formatShiftLabel(dateKey, config);

  const evaluated = evaluateDay(
    {
      dateKey,
      today,
      record: workedAtt ? attendanceFacts(workedAtt) : null,
      leavePortion: leave && leave.status !== 'pending' ? (leave.leaveType === 'Half Day' ? 0.5 : 1) : 0,
      joiningDate,
    },
    config,
    holidaysMap,
  );

  // Build applicable multi-indicator dots for past & today dates.
  const indicators: CalendarDotKind[] = [];
  if (!isFuture) {
    if (holiday) {
      indicators.push(
        holiday.holidayType === 'company'
          ? 'company_holiday'
          : holiday.holidayType === 'optional'
            ? 'optional_holiday'
            : 'gov_holiday',
      );
    }
    if (workedAtt) {
      const late = evaluated.isLate || workedAtt.isLate;
      indicators.push(late ? 'late' : 'present');
    }
    if (leave) {
      indicators.push(leave.status === 'pending' ? 'pending_leave' : 'approved_leave');
    }
    if (!holiday && !workedAtt && (!leave || leave.status === 'pending') && !isSunday && evaluated.status === 'Absent') {
      indicators.push('absent');
    }
  }

  // Mandatory approved holidays (government / company) take precedence over absent/leave/attendance dots.
  if (holiday && !holiday.isOptional) {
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
      indicators,
      tint: holiday.holidayType === 'company' ? 'teal' : 'pink',
      summaryLabel: `${holiday.holidayType === 'company' ? 'Company' : 'Government'} holiday: ${holiday.name}`,
      holiday,
      leave,
      derivedCharge,
      linkedDerivedCharges,
      relatedLeaves,
      attendance: att,
      workingMinutes: evaluated.workingMinutes,
      isLate: false,
      lateMinutes: 0,
      shiftLabel,
    };
  }

  // Optional/festival holiday with no worked record or with optional info: preserve optional holiday card/tint.
  if (holiday && holiday.isOptional && !workedAtt && !leave) {
    return {
      dateKey,
      dayNumber,
      isToday,
      isFuture,
      isSunday,
      kind: 'holiday',
      dotKind: isFuture ? null : 'optional_holiday',
      indicators,
      tint: 'amber',
      summaryLabel: `Optional holiday: ${holiday.name}`,
      holiday,
      leave,
      derivedCharge,
      linkedDerivedCharges,
      relatedLeaves,
      attendance: att,
      workingMinutes: evaluated.workingMinutes,
      isLate: false,
      lateMinutes: 0,
      shiftLabel,
    };
  }

  const isHalfDayLeave = Boolean(leave && (leave.leaveType === 'Half Day' || leave.duration === 0.5));
  const isPendingHalf = Boolean(leave && isHalfDayLeave && leave.status === 'pending');
  const leaveSessionLabel =
    leave?.session === 'am'
      ? 'Morning (AM)'
      : leave?.session === 'pm'
        ? 'Afternoon (PM)'
        : 'morning or afternoon';

  // Display-only clock-in lateness check (never mutates attendance/payroll calculation)
  const daySched = config.schedule[weekdayOfKey(dateKey)];
  const shiftTargetMinutes =
    daySched && daySched.working
      ? Math.max(
          0,
          Number(daySched.end.split(':')[0]) * 60 +
            Number(daySched.end.split(':')[1]) -
            (Number(daySched.start.split(':')[0]) * 60 + Number(daySched.start.split(':')[1])) -
            daySched.breakMinutes,
        )
      : 0;
  const clockInDate = workedAtt?.clockInAt ? toJsDate(workedAtt.clockInAt) : null;
  const workedMeta = {
    breakMinutes: evaluated.breakMinutes ?? 0,
    earlyCheckInMinutes: evaluated.earlyCheckInMinutes ?? 0,
    isEarlyLeave: Boolean(evaluated.isEarlyLeave),
    clampedStartMinute: evaluated.clampedStartMinute,
    clampedEndMinute: evaluated.clampedEndMinute,
    needsReview: Boolean(workedAtt && (evaluated.status === 'Needs review' || workedAtt.status === 'Needs review')),
    shiftTargetMinutes,
  };
  const rawLate =
    workedAtt && daySched?.working && clockInDate
      ? lateInfo(clockInDate, daySched)
      : { isLate: Boolean(workedAtt?.isLate), lateMinutes: workedAtt?.lateMinutes ?? 0 };
  const isDisplayLate = Boolean(workedAtt && (rawLate.isLate || workedAtt.isLate || evaluated.isLate));
  const displayLateMinutes = rawLate.isLate
    ? rawLate.lateMinutes
    : workedAtt?.lateMinutes || evaluated.lateMinutes;

  // Leave priority: Full leave > Late + Half day > Half day
  if (leave && !isHalfDayLeave && (leave.status !== 'pending' || !workedAtt)) {
    const isPending = leave.status === 'pending';
    return {
      dateKey,
      dayNumber,
      isToday,
      isFuture,
      isSunday,
      kind: 'leave',
      dotKind: isFuture ? null : isPending ? 'pending_leave' : 'approved_leave',
      indicators,
      tint: isPending ? null : 'indigo',
      halfDayVisual: null,
      summaryLabel: isPending ? 'Pending leave' : 'Approved leave',
      holiday,
      leave,
      linkedDerivedCharges,
      attendance: att,
      workingMinutes: evaluated.workingMinutes,
      isLate: evaluated.isLate,
      lateMinutes: evaluated.lateMinutes,
      shiftLabel,
    };
  }

  if (leave && isHalfDayLeave) {
    if (isPendingHalf) {
      return {
        dateKey,
        dayNumber,
        isToday,
        isFuture,
        isSunday,
        kind: workedAtt ? 'worked' : 'leave',
        dotKind: isFuture ? null : 'pending_leave',
        indicators,
        tint: null,
        halfDayVisual: 'pending_half',
        leaveSessionLabel,
        summaryLabel: 'Pending half-day leave',
        holiday,
        leave,
        linkedDerivedCharges,
        attendance: workedAtt ?? att,
        workingMinutes: workedAtt ? evaluated.workingMinutes || workedAtt.workingMinutes : 0,
        isLate: isDisplayLate,
        lateMinutes: displayLateMinutes,
        shiftLabel,
      };
    }

    if (workedAtt && isDisplayLate) {
      return {
        dateKey,
        dayNumber,
        isToday,
        isFuture,
        isSunday,
        kind: 'worked',
        dotKind: isFuture ? null : 'late',
        indicators,
        tint: 'amber',
        halfDayVisual: 'late_and_half',
        leaveSessionLabel,
        summaryLabel: 'Late + Half day',
        holiday,
        leave,
        linkedDerivedCharges,
        attendance: workedAtt,
        workingMinutes: evaluated.workingMinutes || workedAtt.workingMinutes,
        isLate: true,
        lateMinutes: displayLateMinutes,
        shiftLabel,
        ...workedMeta,
      };
    }

    return {
      dateKey,
      dayNumber,
      isToday,
      isFuture,
      isSunday,
      kind: workedAtt ? 'worked' : 'leave',
      dotKind: isFuture ? null : 'approved_leave',
      indicators,
      tint: null,
      halfDayVisual: 'approved_half',
      leaveSessionLabel,
      summaryLabel: 'Half day leave',
      holiday,
      leave,
      linkedDerivedCharges,
      attendance: workedAtt ?? att,
      workingMinutes: workedAtt ? evaluated.workingMinutes || workedAtt.workingMinutes : 0,
      isLate: false,
      lateMinutes: 0,
      shiftLabel,
      ...workedMeta,
    };
  }

  if (workedAtt) {
    const late = evaluated.isLate || workedAtt.isLate;
    if (evaluated.status === 'Needs review' || workedAtt.status === 'Needs review') {
      return {
        dateKey,
        dayNumber,
        isToday,
        isFuture,
        isSunday,
        kind: 'worked',
        dotKind: isFuture ? null : 'present',
        indicators,
        tint: 'amber',
        halfDayVisual: null,
        summaryLabel: 'Needs review',
        holiday,
        leave,
        derivedCharge,
        relatedLeaves,
        attendance: workedAtt,
        workingMinutes: evaluated.workingMinutes || workedAtt.workingMinutes,
        isLate: late,
        lateMinutes: evaluated.lateMinutes || workedAtt.lateMinutes,
        shiftLabel,
        ...workedMeta,
      };
    }
    const isMarkedHalfDayPresentOnly =
      !leave &&
      (workedAtt.status === 'Half Day' ||
        (Boolean(workedAtt.clockOutAt) && evaluated.status === 'Half Day') ||
        (derivedCharge?.status === 'active' && derivedCharge.chargeKind === 'auto_half_day'));
    if (isMarkedHalfDayPresentOnly) {
      return {
        dateKey,
        dayNumber,
        isToday,
        isFuture,
        isSunday,
        kind: 'worked',
        dotKind: isFuture ? null : 'present',
        indicators,
        tint: holiday?.isOptional ? 'amber' : null,
        halfDayVisual: 'half_day_present',
        summaryLabel:
          derivedCharge?.status === 'active' && derivedCharge.chargeKind === 'auto_half_day'
            ? derivedCharge.lopPortion > 0
              ? 'Half day (LOP)'
              : 'Half day (auto leave)'
            : 'Half day',
        holiday,
        leave,
        derivedCharge,
        relatedLeaves,
        attendance: workedAtt,
        workingMinutes: evaluated.workingMinutes || workedAtt.workingMinutes,
        isLate: late,
        lateMinutes: evaluated.lateMinutes || workedAtt.lateMinutes,
        shiftLabel,
        ...workedMeta,
      };
    }
    return {
      dateKey,
      dayNumber,
      isToday,
      isFuture,
      isSunday,
      kind: 'worked',
      dotKind: isFuture ? null : late ? 'late' : 'present',
      indicators,
      tint: holiday?.isOptional ? 'amber' : null,
      summaryLabel: late ? 'Late' : evaluated.status ?? workedAtt.status,
      holiday,
      leave,
      derivedCharge,
      relatedLeaves,
      attendance: workedAtt,
      workingMinutes: evaluated.workingMinutes || workedAtt.workingMinutes,
      isLate: late,
      lateMinutes: evaluated.lateMinutes || workedAtt.lateMinutes,
      shiftLabel,
      ...workedMeta,
    };
  }

  if (isSunday) {
    return {
      dateKey,
      dayNumber,
      isToday,
      isFuture,
      isSunday: true,
      kind: derivedCharge ? 'leave' : 'weekly_off',
      dotKind: derivedCharge ? 'approved_leave' : null,
      indicators: derivedCharge ? ['approved_leave'] : [],
      tint: derivedCharge ? 'indigo' : null,
      summaryLabel: derivedCharge ? 'Sunday sandwich' : 'Weekly off',
      holiday,
      derivedCharge,
      relatedLeaves,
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
      kind: derivedCharge ? 'leave' : 'future',
      dotKind: derivedCharge ? 'approved_leave' : null,
      indicators: derivedCharge ? ['approved_leave'] : [],
      tint: null,
      summaryLabel: derivedCharge ? 'Derived leave charge' : 'Scheduled',
      holiday,
      derivedCharge,
      relatedLeaves,
      workingMinutes: 0,
      isLate: false,
      lateMinutes: 0,
      shiftLabel,
    };
  }

  const isAbsent = evaluated.status === 'Absent';
  const shiftActiveForAbsent = isShiftRuleActive(dateKey, config);
  return {
    dateKey,
    dayNumber,
    isToday,
    isFuture: false,
    isSunday: false,
    kind: derivedCharge ? 'leave' : 'absent',
    dotKind: derivedCharge ? 'approved_leave' : isAbsent ? 'absent' : null,
    indicators: derivedCharge ? ['approved_leave'] : indicators,
    tint: null,
    summaryLabel:
      derivedCharge?.chargeKind === 'absent_leave'
        ? derivedCharge.lopPortion > 0
          ? 'Absent · LOP'
          : 'Absent · counted as leave'
        : derivedCharge
          ? 'Derived leave charge'
          : isAbsent
            ? shiftActiveForAbsent
              ? 'Absent · counted as leave'
              : 'Absent'
            : 'No clock-in recorded',
    holiday,
    derivedCharge,
    relatedLeaves,
    workingMinutes: 0,
    isLate: false,
    lateMinutes: 0,
    shiftLabel,
  };
}

function indexDerivedMap(rows: readonly WithId<DerivedLeaveDay>[]): Map<string, WithId<DerivedLeaveDay>> {
  const map = new Map<string, WithId<DerivedLeaveDay>>();
  for (const d of rows) {
    if (d.status !== 'active') continue;
    const prev = map.get(d.chargeDate);
    if (!prev || d.chargeKind !== 'late_penalty') {
      map.set(d.chargeDate, d);
    }
  }
  return map;
}

function buildSingleCalendarDayEntry(params: {
  dateKey: string;
  today: string;
  joiningDate?: string;
  holiday?: MobileCalendarHolidayInfo;
  leave?: WithId<LeaveRecord>;
  derivedCharge?: WithId<DerivedLeaveDay>;
  linkedDerivedCharges?: WithId<DerivedLeaveDay>[];
  relatedLeaves?: WithId<LeaveRecord>[];
  att?: WithId<Attendance>;
  lopPortion?: number;
  paidLeavePortion?: number;
  holidaysMap: HolidayMap;
  config: OfficeConfig;
}): MobileCalendarDayEntry {
  return {
    ...withResolvedCellVisual(buildRawCalendarDayEntry(params), params.lopPortion ?? 0),
    paidLeavePortion: params.paidLeavePortion ?? 0,
  };
}

function indexLinkedDerivedByRequestId(
  derivedDays: readonly WithId<DerivedLeaveDay>[],
): Map<string, WithId<DerivedLeaveDay>[]> {
  const map = new Map<string, WithId<DerivedLeaveDay>[]>();
  for (const d of derivedDays) {
    if (d.status !== 'active') continue;
    for (const reqId of d.sourceRequestIds) {
      const list = map.get(reqId) ?? [];
      list.push(d);
      map.set(reqId, list);
    }
  }
  return map;
}

/**
 * Evaluates a specific list of YYYY-MM-DD dates (used by Week view & Day view across month boundaries).
 */
export function buildMobileAttendanceDaysList(params: {
  dates: string[];
  today: string;
  joiningDate?: string;
  attendanceRows: WithId<Attendance>[];
  leaveRows: WithId<LeaveRecord>[];
  allLeaveRows?: WithId<LeaveRecord>[];
  derivedDays?: WithId<DerivedLeaveDay>[];
  earnedBalance?: number | null;
  nonCountingLeaveTypeIds?: ReadonlySet<string>;
  holidayRows: WithId<Holiday>[];
  holidaysMap: HolidayMap;
  config: OfficeConfig;
}): MobileCalendarDayEntry[] {
  const {
    dates,
    today,
    joiningDate,
    attendanceRows,
    leaveRows,
    allLeaveRows,
    derivedDays = [],
    earnedBalance,
    nonCountingLeaveTypeIds,
    holidayRows,
    holidaysMap,
    config,
  } = params;
  const holidayByDate = indexHolidayMap(holidayRows);
  const leaveByDate = indexLeaveMap(leaveRows);
  const attendanceByDate = indexAttendanceMap(attendanceRows);
  const derivedByDate = indexDerivedMap(derivedDays);
  const linkedByReqId = indexLinkedDerivedByRequestId(derivedDays);
  const allLeaveById = new Map<string, WithId<LeaveRecord>>();
  for (const r of allLeaveRows ?? leaveRows) allLeaveById.set(r.id, r);

  const years = [...new Set(dates.map((d) => Number(d.slice(0, 4))))];
  const lopByDate = new Map<string, number>();
  const paidByDate = new Map<string, number>();
  for (const yr of years) {
    const { lopByDate: yearLop, paidByDate: yearPaid } = computeYearLeaveAllocation({
      year: yr,
      today,
      joiningDate,
      earnedBalance,
      leaveRows: allLeaveRows ?? leaveRows,
      derivedDays,
      nonCountingLeaveTypeIds,
      holidayByDate,
      holidaysMap,
      attendanceByDate,
      leaveByDate,
      config,
    });
    for (const [k, v] of yearLop.entries()) lopByDate.set(k, v);
    for (const [k, v] of yearPaid.entries()) paidByDate.set(k, v);
  }

  return dates.map((dateKey) => {
    const hInfo = holidayByDate.get(dateKey);
    const dc = derivedByDate.get(dateKey);
    const lv = leaveByDate.get(dateKey);
    const linkedDerivedCharges = lv ? linkedByReqId.get(lv.id) : undefined;
    const relatedLeaves = dc
      ? dc.sourceRequestIds
          .map((id) => allLeaveById.get(id))
          .filter((x): x is WithId<LeaveRecord> => Boolean(x))
      : undefined;
    const weekday = weekdayOfKey(dateKey);
    const sched = config.schedule[weekday];
    const isWeeklyOff = weekday === 0 || !sched?.working;
    const hasMandatoryHoliday = Boolean((hInfo && !hInfo.isOptional) || holidaysMap.has(dateKey));
    const isOffDay = isWeeklyOff || hasMandatoryHoliday;
    const paidLeavePortion = isOffDay
      ? dc && dc.status === 'active' && dc.paidPortion > 0
        ? dc.paidPortion
        : 0
      : paidByDate.get(dateKey) ?? 0;
    return buildSingleCalendarDayEntry({
      dateKey,
      today,
      joiningDate,
      holiday: hInfo,
      leave: lv,
      derivedCharge: dc,
      linkedDerivedCharges,
      relatedLeaves,
      att: attendanceByDate.get(dateKey),
      lopPortion: lopByDate.get(dateKey) ?? 0,
      paidLeavePortion,
      holidaysMap,
      config,
    });
  });
}

/**
 * Builds one YYYY-MM-DD map combining attendance, employee leave requests (approved + pending),
 * derived sandwich charges, and holidays with priority:
 * Holiday > Derived Sandwich > LOP > Full leave > Late + half day > Half day > Late > Present.
 */
export function buildMobileAttendanceMonthMap(params: {
  month: string;
  today: string;
  joiningDate?: string;
  attendanceRows: WithId<Attendance>[];
  leaveRows: WithId<LeaveRecord>[];
  allLeaveRows?: WithId<LeaveRecord>[];
  derivedDays?: WithId<DerivedLeaveDay>[];
  earnedBalance?: number | null;
  nonCountingLeaveTypeIds?: ReadonlySet<string>;
  holidayRows: WithId<Holiday>[];
  holidaysMap: HolidayMap;
  config: OfficeConfig;
}): MobileMonthCalendarModel {
  const {
    month,
    today,
    joiningDate,
    attendanceRows,
    leaveRows,
    allLeaveRows,
    derivedDays = [],
    earnedBalance,
    nonCountingLeaveTypeIds,
    holidayRows,
    holidaysMap,
    config,
  } = params;
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const firstKey = `${month}-01`;
  const firstWeekday = weekdayOfKey(firstKey); // 0 = Sun, 1 = Mon ... 6 = Sat
  const leadingEmptyCells = firstWeekday === 0 ? 6 : firstWeekday - 1;

  const holidayByDate = indexHolidayMap(holidayRows);
  const leaveByDate = indexLeaveMap(leaveRows);
  const attendanceByDate = indexAttendanceMap(attendanceRows);
  const derivedByDate = indexDerivedMap(derivedDays);
  const linkedByReqId = indexLinkedDerivedByRequestId(derivedDays);
  const allLeaveById = new Map<string, WithId<LeaveRecord>>();
  for (const r of allLeaveRows ?? leaveRows) allLeaveById.set(r.id, r);
  const approvedLeaveByDate = indexApprovedLeavePortionMap(leaveRows);
  const { lopByDate, paidByDate } = computeYearLeaveAllocation({
    year: y,
    month,
    today,
    joiningDate,
    earnedBalance,
    leaveRows: allLeaveRows ?? leaveRows,
    derivedDays,
    nonCountingLeaveTypeIds,
    holidayByDate,
    holidaysMap,
    attendanceByDate,
    leaveByDate,
    config,
  });

  const days: MobileCalendarDayEntry[] = [];
  const gridCells: MobileCalendarGridCell[] = [];
  const byDate = new Map<string, MobileCalendarDayEntry>();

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
    const hInfo = holidayByDate.get(dateKey);
    const lv = leaveByDate.get(dateKey);
    const dc = derivedByDate.get(dateKey);
    const linkedDerivedCharges = lv ? linkedByReqId.get(lv.id) : undefined;
    const relatedLeaves = dc
      ? dc.sourceRequestIds
          .map((id) => allLeaveById.get(id))
          .filter((x): x is WithId<LeaveRecord> => Boolean(x))
      : undefined;

    const weekday = weekdayOfKey(dateKey);
    const sched = config.schedule[weekday];
    const isWeeklyOff = weekday === 0 || !sched?.working;
    const hasMandatoryHoliday = Boolean((hInfo && !hInfo.isOptional) || holidaysMap.has(dateKey));
    const isOffDay = isWeeklyOff || hasMandatoryHoliday;
    const paidLeavePortion = isOffDay
      ? dc && dc.status === 'active' && dc.paidPortion > 0
        ? dc.paidPortion
        : 0
      : paidByDate.get(dateKey) ?? 0;

    const entry = buildSingleCalendarDayEntry({
      dateKey,
      today,
      joiningDate,
      holiday: hInfo,
      leave: lv,
      derivedCharge: dc,
      linkedDerivedCharges,
      relatedLeaves,
      att: attendanceByDate.get(dateKey),
      lopPortion: lopByDate.get(dateKey) ?? 0,
      paidLeavePortion,
      holidaysMap,
      config,
    });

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
    .filter((h) => isApprovedActiveHoliday(h) && h.date.startsWith(`${month}-`))
    .sort((a, b) => a.date.localeCompare(b.date));

  const computed = computeMonthlySummaryFromMaps({
    month,
    today,
    joiningDate,
    daysInMonth,
    holidayByDate,
    holidaysMap,
    attendanceByDate,
    approvedLeaveByDate,
    paidLeaveByDate: paidByDate,
    derivedByDate,
    lopDays: sumLopDaysForMonth(lopByDate, month),
    config,
  });

  return {
    ...computed,
    leadingEmptyCells,
    days,
    gridCells,
    byDate,
    monthHolidays,
  };
}

/** Computes Monday–Sunday YYYY-MM-DD bounds for the week containing `dateKey` (IST date key). */
export function currentWeekBounds(dateKey: string): { startKey: string; endKey: string; keys: string[] } {
  const [y, m, d] = dateKey.split('-').map(Number);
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

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Formats the Month-view Tamil calendar summary line from approved database rows (e.g.
 * left: "தமிழ் · மார்கழி → தை", right: "Thai 1 · Jan 15"). Returns null when no Tamil data exists.
 */
export function buildMonthTamilBanner(
  monthKey: string,
  tamilDaysByDate?: ReadonlyMap<string, TamilCalendarDay>,
): { leftLabel: string; rightLabel: string } | null {
  if (!tamilDaysByDate || tamilDaysByDate.size === 0) return null;
  const rows: TamilCalendarDay[] = [];
  for (const row of tamilDaysByDate.values()) {
    if (row.date.startsWith(`${monthKey}-`)) {
      rows.push(row);
    }
  }
  if (rows.length === 0) return null;
  rows.sort((a, b) => a.date.localeCompare(b.date));

  const seenTa: string[] = [];
  for (const r of rows) {
    if (!seenTa.includes(r.tamilMonthTa)) seenTa.push(r.tamilMonthTa);
  }
  const leftLabel = `தமிழ் · ${seenTa.join(' → ')}`;

  const anchor = rows.find((r) => r.tamilDay === 1) ?? rows[0];
  const monName = SHORT_MONTHS[Number(anchor.date.slice(5, 7)) - 1] ?? '';
  const dayNum = Number(anchor.date.slice(8, 10));
  return {
    leftLabel,
    rightLabel: `${anchor.tamilMonth} ${anchor.tamilDay} · ${monName} ${dayNum}`,
  };
}

/** Builds the Monday–Sunday week strip items using the same holiday > leave > attendance precedence. */
export function buildMobileWeekDays(params: {
  today: string;
  joiningDate?: string;
  attendanceRows: WithId<Attendance>[];
  leaveRows: WithId<LeaveRecord>[];
  allLeaveRows?: WithId<LeaveRecord>[];
  derivedDays?: WithId<DerivedLeaveDay>[];
  earnedBalance?: number | null;
  nonCountingLeaveTypeIds?: ReadonlySet<string>;
  holidayRows: WithId<Holiday>[];
  holidaysMap: HolidayMap;
  config: OfficeConfig;
}): { startKey: string; endKey: string; days: MobileCalendarDayEntry[] } {
  const { startKey, endKey, keys } = currentWeekBounds(params.today);
  return {
    startKey,
    endKey,
    days: buildMobileAttendanceDaysList({ ...params, dates: keys }),
  };
}
