import type { AttendanceStatus } from '@/types';
import type { DaySchedule, OfficeConfig } from './officeSettings';
import { istMinutesOfDay, parseHHmm, weekdayOfKey } from './time';

/**
 * The single implementation of attendance business rules (brief §6). UI, exports and month close all
 * call these functions; Firestore stores only raw facts (`clockInAt`, `clockOutAt`).
 */

/** Active holidays: date key → name. */
export type HolidayMap = ReadonlyMap<string, string>;

export type DayType =
  { kind: 'holiday'; reason: 'weekly' | 'holiday'; name: string } | { kind: 'working'; schedule: DaySchedule };

/** Sunday or a configured holiday is a holiday; any other day uses that weekday's schedule. */
export function dayType(dateKey: string, config: OfficeConfig, holidays: HolidayMap): DayType {
  const weekday = weekdayOfKey(dateKey);
  const schedule = config.schedule[weekday];
  if (weekday === 0 || !schedule.working) return { kind: 'holiday', reason: 'weekly', name: 'Weekly holiday' };
  const holiday = holidays.get(dateKey);
  if (holiday !== undefined) return { kind: 'holiday', reason: 'holiday', name: holiday };
  return { kind: 'working', schedule };
}

export const isWorkingDay = (dateKey: string, config: OfficeConfig, holidays: HolidayMap): boolean =>
  dayType(dateKey, config, holidays).kind === 'working';

export interface LateInfo {
  isLate: boolean;
  /** Minutes after the scheduled start (not after the grace), 0 when on time. */
  lateMinutes: number;
}

/**
 * Late when the clock-in minute is after `start + grace`, at minute resolution:
 * with 10:00 + 15, 10:15:59 is on time and 10:16:00 is late (16 late minutes).
 */
export function lateInfo(clockIn: Date, schedule: DaySchedule): LateInfo {
  const minute = istMinutesOfDay(clockIn);
  const start = parseHHmm(schedule.start);
  const isLate = minute > start + schedule.graceMinutes;
  return { isLate, lateMinutes: isLate ? minute - start : 0 };
}

export interface WorkedTime {
  spanMinutes: number;
  breakMinutes: number;
  netMinutes: number;
  rawSpanMinutes: number;
  clampedStartMinute: number;
  clampedEndMinute: number;
  earlyCheckInMinutes: number;
  postShiftMinutes: number;
  isEarlyLeave: boolean;
}

/**
 * True ONLY when the server cutover date (`autoHalfDayCutoverDate`) is configured
 * AND `dateKey` is on or after that cutover. While NULL or earlier, exact pre-0012 rules apply.
 */
export function isShiftRuleActive(dateKey: string, config: OfficeConfig): boolean {
  return Boolean(config.autoHalfDayCutoverDate && dateKey >= config.autoHalfDayCutoverDate);
}

/**
 * Counted hours:
 *   - While `autoHalfDayCutoverDate` is NULL or `dateKey` is before cutover: exact pre-0012
 *     unclamped raw span minus break (when raw span >= breakDeductAfterHours).
 *   - On/after cutover: clamped to [shift_start, shift_end], break when clamped span >= threshold.
 */
export function workedTime(
  clockIn: Date,
  clockOut: Date,
  schedule: DaySchedule | null,
  config: OfficeConfig,
  dateKey?: string,
): WorkedTime {
  const rawSpanMinutes = Math.max(0, Math.floor((clockOut.getTime() - clockIn.getTime()) / 60_000));
  const useShiftClamp =
    schedule !== null &&
    Boolean(config.autoHalfDayCutoverDate) &&
    (dateKey === undefined || dateKey >= config.autoHalfDayCutoverDate!);

  if (schedule === null || !useShiftClamp) {
    const applies = schedule !== null && rawSpanMinutes >= config.breakDeductAfterHours * 60;
    const breakMinutes = applies ? schedule.breakMinutes : 0;
    return {
      spanMinutes: rawSpanMinutes,
      breakMinutes,
      netMinutes: Math.max(0, rawSpanMinutes - breakMinutes),
      rawSpanMinutes,
      clampedStartMinute: istMinutesOfDay(clockIn),
      clampedEndMinute: istMinutesOfDay(clockOut),
      earlyCheckInMinutes: 0,
      postShiftMinutes: 0,
      isEarlyLeave: false,
    };
  }

  const rawInMin = istMinutesOfDay(clockIn);
  const rawOutMin = istMinutesOfDay(clockOut);
  const shiftStartMin = parseHHmm(schedule.start);
  const shiftEndMin = parseHHmm(schedule.end);
  const earlyGrace = Math.max(0, config.earlyLeaveGraceMinutes ?? 0);

  const clampedStartMinute = Math.max(rawInMin, shiftStartMin);
  const clampedEndMinute = Math.min(rawOutMin, shiftEndMin);
  // Use second-accurate difference when both times fall inside the same IST day
  const shiftStartDeltaMin = rawInMin < shiftStartMin ? shiftStartMin - rawInMin : 0;
  const shiftEndDeltaMin = rawOutMin > shiftEndMin ? rawOutMin - shiftEndMin : 0;
  const clampedSpanFromClock = Math.max(
    0,
    Math.floor((clockOut.getTime() - clockIn.getTime()) / 60_000) - shiftStartDeltaMin - shiftEndDeltaMin,
  );
  // If raw minutes match cleanly on same day, use exact minute clamp when seconds cross boundary
  const spanMinutes =
    rawOutMin >= rawInMin
      ? Math.max(0, clampedEndMinute - clampedStartMinute)
      : clampedSpanFromClock;

  const applies = spanMinutes >= Math.round(config.breakDeductAfterHours * 60);
  const breakMinutes = applies ? schedule.breakMinutes : 0;
  const netMinutes = Math.max(0, spanMinutes - breakMinutes);

  return {
    spanMinutes,
    breakMinutes,
    netMinutes,
    rawSpanMinutes,
    clampedStartMinute,
    clampedEndMinute,
    earlyCheckInMinutes: Math.max(0, shiftStartMin - rawInMin),
    postShiftMinutes: Math.max(0, rawOutMin - shiftEndMin),
    isEarlyLeave: rawOutMin < shiftEndMin - earlyGrace,
  };
}

export interface AttendanceFacts {
  clockInAt: Date | null;
  clockOutAt: Date | null;
}

export interface DayInput {
  dateKey: string;
  /** Today's IST date key. */
  today: string;
  record?: AttendanceFacts | null;
  /** Leave on this date: 1 (full), 0.5 (half) or 0/undefined. */
  leavePortion?: number;
  /** Days before joining are never Absent. */
  joiningDate?: string;
}

export interface DayResult {
  dateKey: string;
  dayType: DayType;
  /** `null` = nothing to report yet (today or a future day without attendance, or before joining). */
  status: AttendanceStatus | null;
  isLate: boolean;
  lateMinutes: number;
  spanMinutes: number;
  workingMinutes: number;
  breakMinutes?: number;
  earlyCheckInMinutes?: number;
  isEarlyLeave?: boolean;
  clampedStartMinute?: number;
  clampedEndMinute?: number;
}

/**
 * Status matching DB compute_attendance_metrics & attendance policy rules:
 *   Holiday > Full Leave > Incomplete/In Progress > Approved Half Leave (complete) >
 *   Needs review (< half-day min) > Half Day (early leave or < late-only full min) >
 *   Late (late arrival, full shift) > Present > Absent.
 */
export function evaluateDay(input: DayInput, config: OfficeConfig, holidays: HolidayMap): DayResult {
  const type = dayType(input.dateKey, config, holidays);
  const base: DayResult = {
    dateKey: input.dateKey,
    dayType: type,
    status: null,
    isLate: false,
    lateMinutes: 0,
    spanMinutes: 0,
    workingMinutes: 0,
    breakMinutes: 0,
    earlyCheckInMinutes: 0,
    isEarlyLeave: false,
  };
  const clockIn = input.record?.clockInAt ?? null;
  const clockOut = input.record?.clockOutAt ?? null;
  const schedule = type.kind === 'working' ? type.schedule : null;
  const shiftActive = isShiftRuleActive(input.dateKey, config);
  const worked = clockIn && clockOut ? workedTime(clockIn, clockOut, schedule, config, input.dateKey) : null;
  const withTime = worked
    ? {
        spanMinutes: worked.spanMinutes,
        workingMinutes: worked.netMinutes,
        breakMinutes: worked.breakMinutes,
        earlyCheckInMinutes: worked.earlyCheckInMinutes,
        isEarlyLeave: worked.isEarlyLeave,
        clampedStartMinute: worked.clampedStartMinute,
        clampedEndMinute: worked.clampedEndMinute,
      }
    : {};

  if (type.kind === 'holiday') return { ...base, ...withTime, status: clockIn ? 'Present' : 'Holiday' };
  if ((input.leavePortion ?? 0) >= 1) return { ...base, status: 'On Leave' };

  if (clockIn && schedule) {
    const hasApprovedHalfLeave = (input.leavePortion ?? 0) > 0;
    const late = hasApprovedHalfLeave ? { isLate: false, lateMinutes: 0 } : lateInfo(clockIn, schedule);
    if (!clockOut) {
      const status: AttendanceStatus = input.dateKey < input.today ? 'Incomplete' : 'In Progress';
      return { ...base, ...late, status };
    }
    if (!shiftActive) {
      // Exact pre-0012 rules while cutover is NULL or date < cutover.
      const halfDay = config.halfDayMaxHours !== null && worked!.netMinutes < config.halfDayMaxHours * 60;
      const status: AttendanceStatus = halfDay ? 'Half Day' : late.isLate ? 'Late' : 'Present';
      return { ...base, ...late, ...withTime, status };
    }
    if (hasApprovedHalfLeave) {
      return { ...base, ...late, ...withTime, status: 'Present' };
    }
    const isSaturday = weekdayOfKey(input.dateKey) === 6;
    const halfMin = Math.round(
      (isSaturday ? (config.saturdayHalfDayMinHours ?? 2.5) : (config.weekdayHalfDayMinHours ?? 3.5)) * 60,
    );
    const fullMin = Math.round(
      (isSaturday ? (config.saturdayFullDayMinHours ?? 4.5) : (config.weekdayFullDayMinHours ?? 7)) * 60,
    );
    const status: AttendanceStatus =
      worked!.netMinutes < halfMin
        ? 'Needs review'
        : worked!.isEarlyLeave || worked!.netMinutes < fullMin
          ? 'Half Day'
          : late.isLate
            ? 'Late'
            : 'Present';
    return { ...base, ...late, ...withTime, status };
  }

  if ((input.leavePortion ?? 0) > 0) return { ...base, status: 'On Leave' };
  if (input.joiningDate && input.dateKey < input.joiningDate) return base;
  return { ...base, status: input.dateKey < input.today ? 'Absent' : null };
}

export interface DaySummary {
  present: number;
  late: number;
  absent: number;
  halfDay: number;
  onLeave: number;
  holidays: number;
  lateMinutes: number;
  workingMinutes: number;
}

const ATTENDED: ReadonlySet<AttendanceStatus> = new Set(['Present', 'Late', 'Half Day', 'Incomplete', 'In Progress']);

/** Counts for a set of evaluated days. Half Day counts as 0.5 only on/after cutover. */
export function summarizeDays(days: DayResult[], config?: OfficeConfig): DaySummary {
  const s: DaySummary = {
    present: 0,
    late: 0,
    absent: 0,
    halfDay: 0,
    onLeave: 0,
    holidays: 0,
    lateMinutes: 0,
    workingMinutes: 0,
  };
  for (const d of days) {
    const shiftActive = config ? isShiftRuleActive(d.dateKey, config) : false;
    if (d.status && ATTENDED.has(d.status)) s.present += shiftActive && d.status === 'Half Day' ? 0.5 : 1;
    if (d.isLate) s.late++;
    if (d.status === 'Absent') s.absent++;
    if (d.status === 'Half Day') s.halfDay++;
    if (d.status === 'On Leave') s.onLeave++;
    if (d.status === 'Holiday') s.holidays++;
    s.lateMinutes += d.lateMinutes;
    s.workingMinutes += d.workingMinutes;
  }
  return s;
}

export interface MonthInput {
  /** `YYYY-MM`. */
  month: string;
  today: string;
  /** Raw facts by date key. */
  records: ReadonlyMap<string, AttendanceFacts>;
  /** Leave portion by date key (from the leave records' `dates`). */
  leave: ReadonlyMap<string, number>;
  joiningDate?: string;
}

/** Evaluates every calendar day of a month for one employee. */
export function evaluateMonth(input: MonthInput, config: OfficeConfig, holidays: HolidayMap): DayResult[] {
  const [y, m] = input.month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: days }, (_, i) => {
    const dateKey = `${input.month}-${String(i + 1).padStart(2, '0')}`;
    return evaluateDay(
      {
        dateKey,
        today: input.today,
        record: input.records.get(dateKey) ?? null,
        leavePortion: input.leave.get(dateKey),
        joiningDate: input.joiningDate,
      },
      config,
      holidays,
    );
  });
}
