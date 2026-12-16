/**
 * Business-date helpers for the office timezone, Asia/Kolkata (UTC+05:30, no daylight saving).
 *
 * Every business date in TeamAttend is a `YYYY-MM-DD` key in IST and every month a `YYYY-MM` key.
 * Never derive one from `toISOString()` or from the browser's local zone: both give the UTC or device
 * date, which differs from the IST date between 18:30 and 24:00 UTC.
 *
 * The fixed offset matches the Firestore rules, which compute "today" as `request.time + 330 minutes`.
 */

export const OFFICE_TIMEZONE = 'Asia/Kolkata';
export const IST_OFFSET_MINUTES = 330;

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_KEY = /^(\d{4})-(\d{2})$/;
const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/;

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** The instant shifted so its UTC fields read as IST wall-clock fields. */
const toIstFields = (date: Date): Date => new Date(date.getTime() + IST_OFFSET_MINUTES * MS_PER_MINUTE);

/** IST calendar date of an instant, as `YYYY-MM-DD`. */
export function istDateKey(date: Date): string {
  const s = toIstFields(date);
  return `${s.getUTCFullYear()}-${pad2(s.getUTCMonth() + 1)}-${pad2(s.getUTCDate())}`;
}

/** IST month of an instant, as `YYYY-MM`. */
export const istMonthKey = (date: Date): string => istDateKey(date).slice(0, 7);

/** Whole minutes after IST midnight (seconds are dropped: 10:15:59 → 615). */
export function istMinutesOfDay(date: Date): number {
  const s = toIstFields(date);
  return s.getUTCHours() * 60 + s.getUTCMinutes();
}

/** IST weekday of an instant: 0 = Sunday … 6 = Saturday. */
export const istWeekday = (date: Date): number => toIstFields(date).getUTCDay();

/** True for a real calendar date written as `YYYY-MM-DD`. */
export function isDateKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = DATE_KEY.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

export const isMonthKey = (value: unknown): value is string =>
  typeof value === 'string' && MONTH_KEY.test(value) && Number(value.slice(5)) >= 1 && Number(value.slice(5)) <= 12;

function assertDateKey(key: string): void {
  if (!isDateKey(key)) throw new Error(`Invalid date "${key}". Use YYYY-MM-DD.`);
}

/** Calendar arithmetic on date keys (UTC-anchored, so no zone or DST can shift the result). */
const keyToUtcMs = (key: string): number => {
  assertDateKey(key);
  return Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)));
};
const utcMsToKey = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
};

/** Weekday of a date key: 0 = Sunday … 6 = Saturday. */
export const weekdayOfKey = (key: string): number => new Date(keyToUtcMs(key)).getUTCDay();

export const addDays = (key: string, days: number): string => utcMsToKey(keyToUtcMs(key) + days * MS_PER_DAY);

/** Number of calendar days from start to end inclusive (0 or negative when end is before start). */
export const daysInclusive = (start: string, end: string): number =>
  Math.round((keyToUtcMs(end) - keyToUtcMs(start)) / MS_PER_DAY) + 1;

/** Every date key from start to end inclusive; empty when end is before start. */
export function eachDateKey(start: string, end: string): string[] {
  const n = daysInclusive(start, end);
  return Array.from({ length: Math.max(0, n) }, (_, i) => addDays(start, i));
}

export const monthOfKey = (key: string): string => key.slice(0, 7);
export const monthFirst = (month: string): string => `${month}-01`;

export function monthLast(month: string): string {
  if (!isMonthKey(month)) throw new Error(`Invalid month "${month}". Use YYYY-MM.`);
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0));
  return utcMsToKey(d.getTime());
}

export function addMonths(month: string, n: number): string {
  if (!isMonthKey(month)) throw new Error(`Invalid month "${month}". Use YYYY-MM.`);
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + n;
  return `${Math.floor(index / 12)}-${pad2((index % 12) + 1)}`;
}

/** Months from `from` to `to` inclusive; empty when `to` is before `from`. */
export function monthRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** `HH:mm` → minutes after midnight. */
export function parseHHmm(value: string): number {
  const m = HH_MM.exec(value);
  if (!m) throw new Error(`Invalid time "${value}". Use HH:mm (24-hour).`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export const isHHmm = (value: unknown): value is string => typeof value === 'string' && HH_MM.test(value);

export const formatHHmm = (minutes: number): string => `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;

/** The instant at which IST wall-clock `HH:mm` occurs on `dateKey` (used for admin corrections). */
export const istInstant = (dateKey: string, hhmm: string): Date =>
  new Date(keyToUtcMs(dateKey) + (parseHHmm(hhmm) - IST_OFFSET_MINUTES) * MS_PER_MINUTE);

/** Explicit ISO-8601 timestamp carrying the Asia/Kolkata offset (`YYYY-MM-DDTHH:mm:00+05:30`). */
export function istIsoTimestamp(dateKey: string, hhmm: string): string {
  assertDateKey(dateKey);
  parseHHmm(hhmm);
  return `${dateKey}T${hhmm}:00+05:30`;
}
