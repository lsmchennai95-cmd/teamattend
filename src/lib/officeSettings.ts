import { isHHmm, isMonthKey, OFFICE_TIMEZONE, parseHHmm } from './time';

/**
 * Office settings: the single source of working hours and thresholds (doc `officeSettings/active`).
 * Read through `normalizeOfficeSettings`, which fills defaults for missing fields and for the legacy
 * `{timezone, lateAfter}` document, so no component ever hardcodes hours.
 */

export interface DaySchedule {
  working: boolean;
  /** `HH:mm`, IST. */
  start: string;
  /** `HH:mm`, IST. */
  end: string;
  /** Unpaid break deducted from long days (see `breakDeductAfterHours`). */
  breakMinutes: number;
  /** Minutes after `start` that still count as on time. */
  graceMinutes: number;
}

export interface OfficeConfig {
  timezone: typeof OFFICE_TIMEZONE;
  /** Index 0 = Sunday … 6 = Saturday. Sunday is always a weekly holiday. */
  schedule: DaySchedule[];
  /** Net hours below this make a Half Day; `null` disables Half Day. */
  halfDayMaxHours: number | null;
  /** The break is deducted only when the clock-in to clock-out span is at least this many hours. */
  breakDeductAfterHours: number;
  /** When true, employees record their own leave (no approval). Admins can always record leave. */
  employeesCanRecordOwnLeave: boolean;
  /** When true, the joining month's accrual is prorated by remaining calendar days. */
  prorateFirstMonth: boolean;
  /** Last month closed into the ledger (`YYYY-MM`), or `''` when none. */
  lastClosedMonth: string;
  /** Weekday (Mon–Fri) automatic check-out cutoff time (`HH:mm`, IST). */
  autoCheckoutWeekday: string;
  /** Saturday automatic check-out cutoff time (`HH:mm`, IST). */
  autoCheckoutSaturday: string;
  /** Display Tamil calendar month/day headings on mobile Attendance & sheets (default on). */
  showTamilCalendar: boolean;
  /** Minutes before shift end still counted as full shift (0 = strict, default). */
  earlyLeaveGraceMinutes: number;
  /** Minimum net counted hours on Mon-Fri before marking Needs review (default 3.5h). */
  weekdayHalfDayMinHours: number;
  /** Minimum net counted hours on Mon-Fri for a late-only full day (default 7h). */
  weekdayFullDayMinHours: number;
  /** Minimum net counted hours on Saturday before marking Needs review (default 2.5h). */
  saturdayHalfDayMinHours: number;
  /** Minimum net counted hours on Saturday for a late-only full day (default 4.5h). */
  saturdayFullDayMinHours: number;
  /** Server safety switch from leave_policy_engine_state (default false). */
  autoChargesEnabled?: boolean;
  /** Server cutover date (YYYY-MM-DD) for shift-clamped hours & auto half-day leave; null = pre-0012 rules. */
  autoHalfDayCutoverDate?: string | null;
  /** Server cutover date (YYYY-MM-DD) for absent-as-leave; null = pre-0012 rules. */
  autoAbsentCutoverDate?: string | null;
}

const WEEKDAY: DaySchedule = { working: true, start: '10:00', end: '19:00', breakMinutes: 60, graceMinutes: 15 };
const SATURDAY: DaySchedule = { working: true, start: '10:00', end: '15:00', breakMinutes: 0, graceMinutes: 15 };
const SUNDAY: DaySchedule = { working: false, start: '10:00', end: '10:00', breakMinutes: 0, graceMinutes: 0 };

export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const DEFAULT_OFFICE_CONFIG: OfficeConfig = Object.freeze({
  timezone: OFFICE_TIMEZONE,
  schedule: [SUNDAY, WEEKDAY, WEEKDAY, WEEKDAY, WEEKDAY, WEEKDAY, SATURDAY],
  halfDayMaxHours: 4,
  breakDeductAfterHours: 5,
  employeesCanRecordOwnLeave: true,
  prorateFirstMonth: false,
  lastClosedMonth: '',
  autoCheckoutWeekday: '19:10',
  autoCheckoutSaturday: '15:10',
  showTamilCalendar: true,
  earlyLeaveGraceMinutes: 0,
  weekdayHalfDayMinHours: 3.5,
  weekdayFullDayMinHours: 7,
  saturdayHalfDayMinHours: 2.5,
  saturdayFullDayMinHours: 4.5,
  autoChargesEnabled: false,
  autoHalfDayCutoverDate: null,
  autoAbsentCutoverDate: null,
}) as OfficeConfig;

type Raw = Record<string, unknown>;

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);

function normalizeDay(raw: unknown, fallback: DaySchedule): DaySchedule {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const r = raw as Raw;
  return {
    working: bool(r.working, fallback.working),
    start: isHHmm(r.start) ? r.start : fallback.start,
    end: isHHmm(r.end) ? r.end : fallback.end,
    breakMinutes: num(r.breakMinutes, fallback.breakMinutes),
    graceMinutes: num(r.graceMinutes, fallback.graceMinutes),
  };
}

/** Builds a complete config from `officeSettings/active` (or `null` when the doc does not exist). */
export function normalizeOfficeSettings(raw: Raw | null | undefined): OfficeConfig {
  const r = raw ?? {};
  const defaults = DEFAULT_OFFICE_CONFIG.schedule;
  const rawSchedule = r.schedule && typeof r.schedule === 'object' ? (r.schedule as Raw) : null;

  let schedule = defaults.map((d, i) => normalizeDay(rawSchedule?.[String(i)], d));
  // Legacy doc: only `lateAfter` exists. Keep its cutoff by deriving the grace from each working day's start.
  if (!rawSchedule && isHHmm(r.lateAfter)) {
    const cutoff = parseHHmm(r.lateAfter);
    schedule = schedule.map((d) => (d.working ? { ...d, graceMinutes: Math.max(0, cutoff - parseHHmm(d.start)) } : d));
  }
  schedule[0] = { ...SUNDAY }; // Sunday is always the weekly holiday (business decision, also enforced by rules).

  const halfDay =
    r.halfDayMaxHours === null ? null : num(r.halfDayMaxHours, DEFAULT_OFFICE_CONFIG.halfDayMaxHours ?? 4);
  return {
    timezone: OFFICE_TIMEZONE,
    schedule,
    halfDayMaxHours: halfDay,
    breakDeductAfterHours: num(r.breakDeductAfterHours, DEFAULT_OFFICE_CONFIG.breakDeductAfterHours),
    employeesCanRecordOwnLeave: bool(r.employeesCanRecordOwnLeave, DEFAULT_OFFICE_CONFIG.employeesCanRecordOwnLeave),
    prorateFirstMonth: bool(r.prorateFirstMonth, DEFAULT_OFFICE_CONFIG.prorateFirstMonth),
    lastClosedMonth: isMonthKey(r.lastClosedMonth) ? r.lastClosedMonth : '',
    autoCheckoutWeekday: isHHmm(r.autoCheckoutWeekday)
      ? r.autoCheckoutWeekday
      : DEFAULT_OFFICE_CONFIG.autoCheckoutWeekday,
    autoCheckoutSaturday: isHHmm(r.autoCheckoutSaturday)
      ? r.autoCheckoutSaturday
      : DEFAULT_OFFICE_CONFIG.autoCheckoutSaturday,
    showTamilCalendar: bool(r.showTamilCalendar, DEFAULT_OFFICE_CONFIG.showTamilCalendar),
    earlyLeaveGraceMinutes: Math.max(
      0,
      Math.min(120, Math.round(num(r.earlyLeaveGraceMinutes, DEFAULT_OFFICE_CONFIG.earlyLeaveGraceMinutes))),
    ),
    weekdayHalfDayMinHours: num(r.weekdayHalfDayMinHours, DEFAULT_OFFICE_CONFIG.weekdayHalfDayMinHours),
    weekdayFullDayMinHours: num(r.weekdayFullDayMinHours, DEFAULT_OFFICE_CONFIG.weekdayFullDayMinHours),
    saturdayHalfDayMinHours: num(r.saturdayHalfDayMinHours, DEFAULT_OFFICE_CONFIG.saturdayHalfDayMinHours),
    saturdayFullDayMinHours: num(r.saturdayFullDayMinHours, DEFAULT_OFFICE_CONFIG.saturdayFullDayMinHours),
    autoChargesEnabled: bool(r.autoChargesEnabled, false),
    autoHalfDayCutoverDate:
      typeof r.autoHalfDayCutoverDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.autoHalfDayCutoverDate)
        ? r.autoHalfDayCutoverDate
        : null,
    autoAbsentCutoverDate:
      typeof r.autoAbsentCutoverDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.autoAbsentCutoverDate)
        ? r.autoAbsentCutoverDate
        : null,
  };
}

/** Firestore shape of a config (schedule as a map keyed "0"–"6", the format the rules validate). */
export function officeConfigToFirestore(config: OfficeConfig): Raw {
  return {
    timezone: OFFICE_TIMEZONE,
    schedule: Object.fromEntries(config.schedule.map((d, i) => [String(i), { ...d }])),
    halfDayMaxHours: config.halfDayMaxHours,
    breakDeductAfterHours: config.breakDeductAfterHours,
    employeesCanRecordOwnLeave: config.employeesCanRecordOwnLeave,
    prorateFirstMonth: config.prorateFirstMonth,
    lastClosedMonth: config.lastClosedMonth,
    autoCheckoutWeekday: config.autoCheckoutWeekday,
    autoCheckoutSaturday: config.autoCheckoutSaturday,
    showTamilCalendar: config.showTamilCalendar,
  };
}

/** Returns problems with a config an admin is about to save; empty when valid. */
export function validateOfficeConfig(config: OfficeConfig): string[] {
  const errors: string[] = [];
  config.schedule.forEach((d, i) => {
    if (i === 0) {
      if (d.working) errors.push('Sunday is always the weekly holiday.');
      return;
    }
    const name = WEEKDAY_NAMES[i];
    // Monday–Saturday are fixed working days (brief §1); the rules only exempt Sunday and holidays.
    if (!d.working) return void errors.push(`${name} must remain a working day; add holidays instead.`);
    if (!isHHmm(d.start) || !isHHmm(d.end)) return void errors.push(`${name}: use HH:mm times.`);
    if (parseHHmm(d.end) <= parseHHmm(d.start)) errors.push(`${name}: end must be after start.`);
    if (!Number.isInteger(d.graceMinutes) || d.graceMinutes < 0 || d.graceMinutes > 120)
      errors.push(`${name}: grace must be 0–120 minutes.`);
    if (!Number.isInteger(d.breakMinutes) || d.breakMinutes < 0 || d.breakMinutes > 180)
      errors.push(`${name}: break must be 0–180 minutes.`);
  });
  if (config.halfDayMaxHours !== null && !(config.halfDayMaxHours > 0 && config.halfDayMaxHours <= 12))
    errors.push('Half-day threshold must be between 0 and 12 hours, or disabled.');
  if (!(config.breakDeductAfterHours >= 0 && config.breakDeductAfterHours <= 24))
    errors.push('Break rule hours must be between 0 and 24.');
  if (!isHHmm(config.autoCheckoutWeekday))
    errors.push('Weekday auto check-out time must be HH:mm (IST).');
  if (!isHHmm(config.autoCheckoutSaturday))
    errors.push('Saturday auto check-out time must be HH:mm (IST).');
  return errors;
}
