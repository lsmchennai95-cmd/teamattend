import { dayType, type HolidayMap } from '@/lib/attendanceRules';
import type { OfficeConfig } from '@/lib/officeSettings';
import { istMinutesOfDay, parseHHmm } from '@/lib/time';

/** Formats `HH:mm` into 12-hour clock without leading zero on hour (e.g. "7:00 PM"). */
export function format12HourShort(hhmm: string): string {
  const [hRaw, mRaw] = hhmm.split(':').map(Number);
  const period = hRaw >= 12 ? 'PM' : 'AM';
  const h12 = hRaw % 12 === 0 ? 12 : hRaw % 12;
  return `${h12}:${String(mRaw).padStart(2, '0')} ${period}`;
}

/** Formats worked minutes as `HHh MMm` (e.g. 484 -> "08h 04m"). */
export function formatWorkedSoFarPadded(minutes: number): string {
  const safe = Math.max(0, Math.floor(minutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m`;
}

/**
 * Returns whether the current IST time is strictly before today's scheduled shift end,
 * plus the formatted shift end label for the amber chip ("Before shift end · 7:00 PM").
 */
export function shouldShowBeforeShiftEndChip(
  nowDate: Date,
  dateKey: string,
  config: OfficeConfig,
  holidays: HolidayMap,
): { show: boolean; shiftEndLabel: string } {
  const dt = dayType(dateKey, config, holidays);
  if (dt.kind !== 'working') return { show: false, shiftEndLabel: '' };
  const currentMinute = istMinutesOfDay(nowDate);
  const endMinute = parseHHmm(dt.schedule.end);
  if (currentMinute >= endMinute) return { show: false, shiftEndLabel: '' };
  return {
    show: true,
    shiftEndLabel: format12HourShort(dt.schedule.end),
  };
}
