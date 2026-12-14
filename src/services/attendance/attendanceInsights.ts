import { dayType, workedTime, type HolidayMap } from '@/lib/attendanceRules';
import type { OfficeConfig } from '@/lib/officeSettings';
import { istMinutesOfDay, parseHHmm } from '@/lib/time';
import type { Attendance } from '@/types';
import { toJsDate } from '@/utils/date';

export interface AttendanceTimingDetails {
  breakMinutes: number;
  earlyDepartureMinutes: number;
}

/**
 * Derives break duration and early departure minutes from raw clock-in/out times
 * against the active office schedule and holidays.
 */
export function computeAttendanceTiming(
  row: Pick<Attendance, 'attendanceDate' | 'clockInAt' | 'clockOutAt'>,
  config: OfficeConfig,
  holidays: HolidayMap,
): AttendanceTimingDetails {
  const clockIn = toJsDate(row.clockInAt);
  const clockOut = toJsDate(row.clockOutAt);
  if (!clockIn || !clockOut) {
    return { breakMinutes: 0, earlyDepartureMinutes: 0 };
  }

  const dt = dayType(row.attendanceDate, config, holidays);
  const schedule = dt.kind === 'working' ? dt.schedule : null;
  const { breakMinutes } = workedTime(clockIn, clockOut, schedule, config);

  let earlyDepartureMinutes = 0;
  if (schedule) {
    const outMinute = istMinutesOfDay(clockOut);
    const scheduledEnd = parseHHmm(schedule.end);
    if (outMinute < scheduledEnd) {
      earlyDepartureMinutes = scheduledEnd - outMinute;
    }
  }

  return { breakMinutes, earlyDepartureMinutes };
}
