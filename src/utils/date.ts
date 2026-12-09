import dayjs, { type Dayjs } from 'dayjs';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';
import type { Timestamp } from 'firebase/firestore';
import { DATE_FORMAT, OFFICE_TIMEZONE } from '@/lib/constants';

dayjs.extend(utc);
dayjs.extend(timezone);

export { dayjs, type Dayjs };

/** Current moment in the office timezone. */
export const officeNow = (): Dayjs => dayjs().tz(OFFICE_TIMEZONE);

/** Today's attendance date (YYYY-MM-DD) in the office timezone, computed at call time. */
export const officeToday = (): string => officeNow().format(DATE_FORMAT);

/** First and last calendar date (YYYY-MM-DD) of the month containing `month`. */
export function monthBounds(month: Dayjs): { first: string; last: string } {
  return {
    first: month.startOf('month').format(DATE_FORMAT),
    last: month.endOf('month').format(DATE_FORMAT),
  };
}

/** Converts "HH:mm" to minutes after midnight. */
export function timeToMinutes(hhmm: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!match) throw new Error(`Invalid time "${hhmm}". Use HH:mm.`);
  return Number(match[1]) * 60 + Number(match[2]);
}

export const formatTime = (ts?: Timestamp | null): string =>
  ts ? dayjs(ts.toDate()).tz(OFFICE_TIMEZONE).format('hh:mm A') : '—';

export const formatDate = (isoDate?: string, pattern = 'ddd, MMM D, YYYY'): string =>
  isoDate ? dayjs(isoDate).format(pattern) : '—';

export const formatDateTime = (ts?: Timestamp | null): string =>
  ts ? dayjs(ts.toDate()).tz(OFFICE_TIMEZONE).format('MMM D, YYYY hh:mm A') : '—';

export function formatDuration(minutes?: number): string {
  if (!minutes) return '—';
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
