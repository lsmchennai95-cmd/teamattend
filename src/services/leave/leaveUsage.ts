import { weekdayOfKey } from '@/lib/time';
import type { LeaveRecord, LeaveType } from '@/types';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Enumerates YYYY-MM-DD dates from start to end inclusive (UTC-safe string arithmetic). */
export function eachDate(start: string, end: string): string[] {
  if (!ISO_DATE.test(start) || !ISO_DATE.test(end)) throw new Error('Dates must use YYYY-MM-DD.');
  const out: string[] = [];
  const cursor = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (cursor <= last) {
    out.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

/**
 * v1 duration (calendar days, Sundays included). Kept for existing callers and tests only; v2 entries use
 * planLeave() in src/lib/leaveRules.ts, which counts working days.
 */
export function leaveDuration(type: LeaveType, start: string, end: string): number {
  if (type === 'Half Day') return 0.5;
  const days = eachDate(start, end).length;
  if (days <= 0) throw new Error('End date must be on or after start date.');
  return days;
}

type LeaveSpan = Pick<LeaveRecord, 'startDate' | 'endDate' | 'leaveType' | 'duration'> & {
  status?: LeaveRecord['status'];
};

/**
 * Map of date → leave days (1 or 0.5) covered by the records. Cancelled records and Sundays (the weekly
 * holiday, never a leave day) are skipped. Configured holidays are not known here; v2 code that needs exact
 * leave days reads the `leaveDays` markers instead.
 */
export function leaveDaysByDate(records: LeaveSpan[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const r of records) {
    if (!ISO_DATE.test(r.startDate) || r.status === 'cancelled') continue;
    const end = ISO_DATE.test(r.endDate) ? r.endDate : r.startDate;
    const perDay = r.leaveType === 'Half Day' ? 0.5 : 1;
    for (const d of eachDate(r.startDate, end)) {
      if (weekdayOfKey(d) === 0) continue;
      map.set(d, Math.min(1, (map.get(d) ?? 0) + perDay));
    }
  }
  return map;
}

/** Total leave days used between `first` and `last` (inclusive), clipping multi-day spans. */
export function leaveDaysInRange(records: LeaveSpan[], first: string, last: string): number {
  let total = 0;
  for (const [date, days] of leaveDaysByDate(records)) if (date >= first && date <= last) total += days;
  return total;
}
