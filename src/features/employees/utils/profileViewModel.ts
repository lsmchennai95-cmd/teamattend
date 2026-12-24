import type {
  MobileCalendarDayEntry,
  MobileMonthCalendarModel,
} from '@/features/attendance/utils/mobileCalendarMap';
import type { CompanyLeavePolicySettings } from '@/lib/companyLeavePolicy';
import { addMonths, daysInclusive, isDateKey, monthFirst, monthLast, monthOfKey, weekdayOfKey } from '@/lib/time';
import { formatShortDisplayDate, type TenureResult } from '@/lib/traineeLeave';
import type { WithId } from '@/services/supabase/realtime';
import type { OfficeConfig } from '@/lib/officeSettings';
import type { Attendance, LeaveRecord } from '@/types';
import { formatDate, formatTime, toJsDate } from '@/utils/date';

export type ProfileTabId = 'overview' | 'work' | 'account';

export const PROFILE_TABS: ReadonlyArray<{ id: ProfileTabId; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'work', label: 'Work' },
  { id: 'account', label: 'Account' },
];

export function resolveNextProfileTab(current: ProfileTabId, key: string): ProfileTabId | null {
  const idx = PROFILE_TABS.findIndex((t) => t.id === current);
  if (idx === -1) return null;
  if (key === 'ArrowRight') return PROFILE_TABS[(idx + 1) % PROFILE_TABS.length].id;
  if (key === 'ArrowLeft') return PROFILE_TABS[(idx - 1 + PROFILE_TABS.length) % PROFILE_TABS.length].id;
  if (key === 'Home') return PROFILE_TABS[0].id;
  if (key === 'End') return PROFILE_TABS[PROFILE_TABS.length - 1].id;
  return null;
}

export interface FreeLatesSummary {
  lateCount: number;
  freeAllowance: number;
  remaining: number;
  isOverLimit: boolean;
  valueText: string;
  statusText: string;
  tone: 'green' | 'amber' | 'red';
}

const fmtDays = (n: number): string => {
  const clean = Math.round(n * 100) / 100;
  if (Object.is(clean, -0)) return '0';
  return Number.isInteger(clean) ? String(clean) : String(clean);
};

/**
 * Formats monthly free lates against the policy allowance (default 2: 1st and 2nd free).
 * Examples (allowance = 2):
 *  - 0 -> "0 of 2" ("2 free left")
 *  - 1 -> "1 of 2" ("1 free left")
 *  - 2 -> "2 of 2" ("0 free left")
 *  - 3 -> "3 of 2" ("1 extra late")
 */
export function formatFreeLates(lateCount: number, freeAllowance = 2): FreeLatesSummary {
  const safeLate = Math.max(0, Math.floor(lateCount));
  const safeAllow = Math.max(0, Math.floor(freeAllowance));
  const remaining = Math.max(0, safeAllow - safeLate);
  const extra = Math.max(0, safeLate - safeAllow);
  const isOverLimit = safeLate > safeAllow;

  let statusText: string;
  let tone: 'green' | 'amber' | 'red';
  if (isOverLimit) {
    statusText = `${extra} extra ${extra === 1 ? 'late' : 'lates'}`;
    tone = 'red';
  } else if (remaining === 0 && safeAllow > 0) {
    statusText = 'No free left';
    tone = 'amber';
  } else {
    statusText = `${remaining} free left`;
    tone = 'green';
  }

  return {
    lateCount: safeLate,
    freeAllowance: safeAllow,
    remaining,
    isOverLimit,
    valueText: `${safeLate} of ${safeAllow}`,
    statusText,
    tone,
  };
}

export interface JourneyProgressModel {
  percent: number;
  joinedLabel: string;
  todayLabel: string;
  nextLabel: string;
  daysLeftLabel: string;
}

/**
 * Computes progress along the current monthly tenure cycle using the exact dates
 * returned by the existing `tenure()` helper.
 */
export function computeJourneyProgress(ten: TenureResult): JourneyProgressModel {
  const joinedLabel = ten.joinedDate ? formatShortDisplayDate(ten.joinedDate) : '—';
  const nextLabel = ten.nextAnniversaryDate ? formatShortDisplayDate(ten.nextAnniversaryDate) : '—';
  const daysLeftLabel =
    ten.daysLeftToNextMonth !== null
      ? `${ten.daysLeftToNextMonth} ${ten.daysLeftToNextMonth === 1 ? 'day' : 'days'} left`
      : '—';

  if (ten.kind !== 'active' || ten.daysLeftToNextMonth === null) {
    return {
      percent: 0,
      joinedLabel,
      todayLabel: ten.formatted,
      nextLabel,
      daysLeftLabel,
    };
  }

  const cycleTotal = Math.max(1, ten.days + ten.daysLeftToNextMonth);
  const percent = Math.min(100, Math.max(0, Math.round((ten.days / cycleTotal) * 100)));

  return {
    percent,
    joinedLabel,
    todayLabel: ten.formatted,
    nextLabel,
    daysLeftLabel,
  };
}

export type ProfileActivityKind = 'clock_in' | 'late' | 'leave_applied' | 'leave_cancelled';

export interface ProfileActivityItem {
  id: string;
  kind: ProfileActivityKind;
  sortKey: number;
  title: string;
  subtitle: string;
  badgeLabel: string;
  badgeTone: 'green' | 'late' | 'indigo' | 'grey';
}

function toTimestampMs(value: unknown, fallbackDateKey: string): number {
  const jsDate = toJsDate(value as Parameters<typeof toJsDate>[0]);
  if (jsDate) return jsDate.getTime();
  const parsed = Date.parse(`${fallbackDateKey}T00:00:00+05:30`);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Builds the last N (default 3) activity entries strictly from already-loaded
 * attendance and leave records. Never includes leave reasons, emails, or tokens.
 */
export function buildRecentActivity(params: {
  attendanceRows: ReadonlyArray<WithId<Attendance>>;
  leaveRows: ReadonlyArray<WithId<LeaveRecord>>;
  limit?: number;
}): ProfileActivityItem[] {
  const { attendanceRows, leaveRows, limit = 3 } = params;
  const items: ProfileActivityItem[] = [];

  for (const row of attendanceRows) {
    if (!row.clockInAt) continue;
    const isLate = Boolean(row.isLate);
    const timeLabel = formatTime(row.clockInAt);
    const dateLabel = formatDate(row.attendanceDate, 'ddd, D MMM');
    items.push({
      id: `att-${row.id}`,
      kind: isLate ? 'late' : 'clock_in',
      sortKey: toTimestampMs(row.clockInAt, row.attendanceDate),
      title: isLate ? 'Clocked in late' : 'Clocked in',
      subtitle: isLate && row.lateMinutes > 0
        ? `${dateLabel} · ${timeLabel} (+${row.lateMinutes}m)`
        : `${dateLabel} · ${timeLabel}`,
      badgeLabel: isLate ? 'Late' : 'On time',
      badgeTone: isLate ? 'late' : 'green',
    });
  }

  for (const row of leaveRows) {
    if (row.status === 'rejected') continue;
    const leaveName = row.leaveTypeName || row.leaveType || 'Leave';
    const durText = `${fmtDays(row.duration)} ${row.duration === 1 ? 'day' : 'days'}`;
    const rangeLabel =
      row.endDate && row.endDate !== row.startDate
        ? `${formatDate(row.startDate, 'D MMM')} – ${formatDate(row.endDate, 'D MMM')}`
        : formatDate(row.startDate, 'D MMM');

    if (row.status === 'cancelled') {
      items.push({
        id: `leave-cancel-${row.id}`,
        kind: 'leave_cancelled',
        sortKey: toTimestampMs(row.cancelledAt ?? row.updatedAt ?? row.createdAt, row.startDate),
        title: 'Leave cancelled',
        subtitle: `${leaveName} · ${rangeLabel} (${durText})`,
        badgeLabel: 'Cancelled',
        badgeTone: 'grey',
      });
    } else if (row.status === 'approved' || row.status === 'recorded' || row.status === 'pending') {
      items.push({
        id: `leave-apply-${row.id}`,
        kind: 'leave_applied',
        sortKey: toTimestampMs(row.createdAt ?? row.updatedAt, row.startDate),
        title: row.status === 'pending' ? 'Leave requested' : 'Leave applied',
        subtitle: `${leaveName} · ${rangeLabel} (${durText})`,
        badgeLabel: row.status === 'pending' ? 'Pending' : 'Applied',
        badgeTone: 'indigo',
      });
    }
  }

  return items
    .sort((a, b) => b.sortKey - a.sortKey || a.id.localeCompare(b.id))
    .slice(0, Math.max(0, limit));
}

function compactHour(hhmm: string): string {
  const [hRaw, mRaw] = hhmm.split(':').map(Number);
  if (!Number.isFinite(hRaw)) return hhmm;
  const h12 = hRaw % 12 === 0 ? 12 : hRaw % 12;
  if (!mRaw) return String(h12);
  return `${h12}:${String(mRaw).padStart(2, '0')}`;
}

export interface WorkWeekDayItem {
  weekday: number;
  shortLabel: string;
  hoursLabel: string;
  working: boolean;
  isToday: boolean;
}

const WEEK_ORDER = [
  { weekday: 1, shortLabel: 'Mon' },
  { weekday: 2, shortLabel: 'Tue' },
  { weekday: 3, shortLabel: 'Wed' },
  { weekday: 4, shortLabel: 'Thu' },
  { weekday: 5, shortLabel: 'Fri' },
  { weekday: 6, shortLabel: 'Sat' },
  { weekday: 0, shortLabel: 'Sun' },
] as const;

export function buildWorkWeekDays(params: {
  config: OfficeConfig;
  saturdayStart?: string;
  saturdayEnd?: string;
  today: string;
}): WorkWeekDayItem[] {
  const { config, saturdayStart, saturdayEnd, today } = params;
  const todayWeekday = weekdayOfKey(today);

  return WEEK_ORDER.map(({ weekday, shortLabel }) => {
    const slot = config.schedule[weekday];
    const isWorking = weekday === 0 ? false : Boolean(slot?.working);
    const start = weekday === 6 && saturdayStart ? saturdayStart : slot?.start;
    const end = weekday === 6 && saturdayEnd ? saturdayEnd : slot?.end;
    const hoursLabel =
      isWorking && start && end ? `${compactHour(start)}–${compactHour(end)}` : 'Off';

    return {
      weekday,
      shortLabel,
      hoursLabel,
      working: isWorking,
      isToday: weekday === todayWeekday,
    };
  });
}

/**
 * Formats today's shift start–end time cleanly for the Profile v3 hero card tile
 * (e.g. "10–7" on weekdays, "10–3" on Saturday, "Off" on Sunday).
 */
export function formatHeroShiftRange(params: {
  config: OfficeConfig;
  saturdayStart?: string;
  saturdayEnd?: string;
  today: string;
}): string {
  const week = buildWorkWeekDays(params);
  const current = week.find((d) => d.isToday);
  return current ? current.hoursLabel : '—';
}

export interface CompanyRuleItem {
  key: string;
  title: string;
  detail: string;
}

function ordinalLabel(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  const mod10 = n % 10;
  if (mod10 === 1) return `${n}st`;
  if (mod10 === 2) return `${n}nd`;
  if (mod10 === 3) return `${n}rd`;
  return `${n}th`;
}

/**
 * Derives readable policy summary bullets strictly from the active
 * `CompanyLeavePolicySettings` without inventing new rules.
 */
export function buildCompanyRulesItems(
  settings: CompanyLeavePolicySettings,
  versionLabel: string,
): CompanyRuleItem[] {
  const satDetail = settings.saturday.allow_half_day
    ? `Shift ${compactHour(settings.saturday.start)}–${compactHour(settings.saturday.end)}; full day counts as ${fmtDays(settings.saturday.full_day_leave_counts_as)}d, half-day allowed.`
    : `Full day only (${fmtDays(settings.saturday.full_day_leave_counts_as)} day); shift ${compactHour(settings.saturday.start)}–${compactHour(settings.saturday.end)}.`;

  const sunTriggers = [
    settings.sunday_sandwich.saturday_leave ? 'Saturday leave' : null,
    settings.sunday_sandwich.monday_full ? 'Monday full day' : null,
    settings.sunday_sandwich.monday_first_half ? 'Monday first half (AM)' : null,
    settings.sunday_sandwich.monday_second_half ? 'Monday second half (PM)' : null,
  ].filter(Boolean);
  const sunDetail = settings.sunday_sandwich.enabled
    ? `${sunTriggers.join(', ')} counts Sunday once.`
    : 'Currently turned off.';

  const holTriggers = [
    settings.holiday_sandwich.day_before ? 'day before' : null,
    settings.holiday_sandwich.day_after ? 'day after' : null,
  ].filter(Boolean);
  const holDetail = settings.holiday_sandwich.enabled
    ? `Leave on ${holTriggers.join(' or ')} a holiday counts the holiday once.`
    : 'Currently turned off.';

  const freeCount = Math.max(0, settings.late_penalty.starts_at - 1);
  const freeText =
    freeCount === 0
      ? 'Deduction applies from 1st late'
      : Array.from({ length: freeCount }, (_, i) => ordinalLabel(i + 1))
          .join(freeCount === 2 ? ' and ' : ', ')
          .concat(' free');
  const dedLabel =
    settings.late_penalty.deduction_per_late === 0.5
      ? 'half a leave'
      : `${fmtDays(settings.late_penalty.deduction_per_late)} day leave`;
  const lateDetail = settings.late_penalty.enabled
    ? `${freeText}, then ${dedLabel} per extra late${settings.late_penalty.resets_monthly ? ' (resets monthly).' : '.'}`
    : 'Currently turned off.';

  return [
    { key: 'saturday', title: 'Saturday leave', detail: satDetail },
    { key: 'sunday-sandwich', title: 'Sunday sandwich', detail: sunDetail },
    { key: 'holiday-sandwich', title: 'Holiday sandwich', detail: holDetail },
    { key: 'late-rule', title: `Late rule (v${versionLabel})`, detail: lateDetail },
  ];
}

export interface ReportPeriodOption {
  monthKey: string;
  label: string;
  fullLabel: string;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const MONTH_FULL = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export function formatMonthLabel(monthKey: string, full = false): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return monthKey;
  return `${(full ? MONTH_FULL : MONTH_SHORT)[m - 1]} ${y}`;
}

/** Period chips: This month, Last month, and one earlier month. */
export function getReportPeriodOptions(today: string): ReportPeriodOption[] {
  const current = monthOfKey(today);
  const last = addMonths(current, -1);
  const earlier = addMonths(current, -2);
  return [
    { monthKey: current, label: 'This month', fullLabel: formatMonthLabel(current, true) },
    { monthKey: last, label: 'Last month', fullLabel: formatMonthLabel(last, true) },
    { monthKey: earlier, label: formatMonthLabel(earlier), fullLabel: formatMonthLabel(earlier, true) },
  ];
}

export type ReportPeriodMode = 'this_month' | 'last_month' | 'custom';

export const REPORT_MAX_RANGE_DAYS = 366;

export interface ReportDateRange {
  startDate: string;
  endDate: string;
}

export interface ReportDateRangeValidation {
  ok: boolean;
  error: string | null;
}

/** Resolves the start/end date keys for the chosen export period mode in office TZ (IST). */
export function resolveReportDateRange(params: {
  mode: ReportPeriodMode;
  today: string;
  customStart: string;
  customEnd: string;
}): ReportDateRange {
  const { mode, today, customStart, customEnd } = params;
  const currentMonth = monthOfKey(today);
  if (mode === 'this_month') {
    return {
      startDate: monthFirst(currentMonth),
      endDate: today,
    };
  }
  if (mode === 'last_month') {
    const prev = addMonths(currentMonth, -1);
    return {
      startDate: monthFirst(prev),
      endDate: monthLast(prev),
    };
  }
  return {
    startDate: customStart,
    endDate: customEnd,
  };
}

/** Validates a custom attendance report date range against office `today` (IST). */
export function validateReportDateRange(
  startDate: string,
  endDate: string,
  today: string,
): ReportDateRangeValidation {
  if (!startDate || !endDate) {
    return { ok: false, error: 'Please select both a start date and an end date.' };
  }
  if (!isDateKey(startDate) || !isDateKey(endDate)) {
    return { ok: false, error: 'Please enter valid calendar dates.' };
  }
  if (startDate > endDate) {
    return { ok: false, error: 'Start date cannot be later than end date.' };
  }
  if (startDate > today || endDate > today) {
    return { ok: false, error: 'Future dates are not allowed for attendance reports.' };
  }
  if (daysInclusive(startDate, endDate) > REPORT_MAX_RANGE_DAYS) {
    return { ok: false, error: 'Please select a date range of 12 months or less.' };
  }
  return { ok: true, error: null };
}

/** Formats a `YYYY-MM-DD` date key as `01 Dec 2026`. */
export function formatReportDisplayDate(dateKey: string): string {
  if (!isDateKey(dateKey)) return dateKey || '—';
  const [y, m, d] = dateKey.split('-').map(Number);
  return `${String(d).padStart(2, '0')} ${MONTH_SHORT[m - 1]} ${y}`;
}

/** Formats a human-readable date range label (e.g. `01 Dec 2026 – 22 Dec 2026`). */
export function formatDateRangeLabel(startDate: string, endDate: string): string {
  if (!startDate || !endDate) return '—';
  if (startDate === endDate) return formatReportDisplayDate(startDate);
  return `${formatReportDisplayDate(startDate)} – ${formatReportDisplayDate(endDate)}`;
}

/**
 * Sanitises report filenames to `attendance-<TA-id>-<YYYY-MM>` with letters,
 * digits, and dashes only (no slashes, spaces, or unsafe characters).
 */
export function sanitizeReportFilename(
  employeeId: string | null | undefined,
  monthKey: string,
): string {
  const cleanId = (employeeId || 'employee')
    .trim()
    .replace(/[^A-Za-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'employee';
  const cleanMonth = monthKey
    .trim()
    .replace(/[^0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'month';
  return `attendance-${cleanId}-${cleanMonth}`;
}

/**
 * Sanitises date-range report filenames to
 * `attendance-<TA-id>-<YYYY-MM-DD>-to-<YYYY-MM-DD>` with letters, digits, and dashes only.
 */
export function buildReportRangeFilename(
  employeeId: string | null | undefined,
  startDate: string,
  endDate: string,
): string {
  const cleanId = (employeeId || 'employee')
    .trim()
    .replace(/[^A-Za-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'employee';
  const cleanStart = (startDate || 'start')
    .trim()
    .replace(/[^0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'start';
  const cleanEnd = (endDate || 'end')
    .trim()
    .replace(/[^0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'end';
  return `attendance-${cleanId}-${cleanStart}-to-${cleanEnd}`;
}

/**
 * Protects CSV spreadsheets against formula injection by prefixing any cell
 * starting with `=`, `+`, `-`, `@` (or control chars `\t`, `\r`) with a single quote.
 */
export function sanitizeCsvFormulaCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (text.length === 0) return '';
  if (/^[=+\-@\t\r]/.test(text)) {
    return `'${text}`;
  }
  return text;
}

function escapeQuotedCsv(value: string | number | boolean | null | undefined): string {
  const safe = sanitizeCsvFormulaCell(value);
  return `"${safe.replace(/"/g, '""')}"`;
}

export interface AttendanceReportRow {
  date: string;
  checkIn: string;
  checkOut: string;
  lateMinutes: number;
  status: string;
  leaveLop: string;
  sandwich: string;
  workingMinutes: number;
}

export interface AttendanceReportTotals {
  presentDays: number;
  lateDays: number;
  absentDays: number;
  leaveDays: number;
  lopDays: number;
  sandwichDays: number;
  totalLateMinutes: number;
  totalWorkingMinutes: number;
}

export interface AttendanceReportData {
  monthKey: string;
  monthLabel: string;
  startDate?: string;
  endDate?: string;
  periodLabel?: string;
  generatedAtLabel?: string;
  employeeId: string;
  employeeName: string;
  filenameBase: string;
  rows: AttendanceReportRow[];
  totals: AttendanceReportTotals;
}

function describeLeaveLop(entry: MobileCalendarDayEntry): { text: string; leavePortion: number; lopPortion: number } {
  const hasActiveDerived = entry.derivedCharge?.status === 'active';
  if (hasActiveDerived && entry.derivedCharge) {
    const parts: string[] = [];
    if (entry.derivedCharge.paidPortion > 0) parts.push(`${fmtDays(entry.derivedCharge.paidPortion)}d Leave`);
    if (entry.derivedCharge.lopPortion > 0) parts.push(`${fmtDays(entry.derivedCharge.lopPortion)}d LOP`);
    return {
      text: parts.join(' + ') || '—',
      leavePortion: entry.derivedCharge.paidPortion,
      lopPortion: entry.derivedCharge.lopPortion,
    };
  }
  const paid = entry.paidLeavePortion ?? 0;
  const lop = entry.lopPortion ?? 0;
  const parts: string[] = [];
  if (paid > 0) parts.push(`${fmtDays(paid)}d Leave`);
  if (lop > 0) parts.push(`${fmtDays(lop)}d LOP`);
  if (parts.length === 0 && entry.leave && entry.leave.status !== 'pending') {
    const dur = entry.leave.leaveType === 'Half Day' ? 0.5 : 1;
    if (entry.isLopDay) {
      return { text: `${fmtDays(dur)}d LOP`, leavePortion: 0, lopPortion: dur };
    }
    return { text: `${fmtDays(dur)}d Leave`, leavePortion: dur, lopPortion: 0 };
  }
  return {
    text: parts.join(' + ') || '—',
    leavePortion: paid,
    lopPortion: lop,
  };
}

function describeSandwich(entry: MobileCalendarDayEntry): { text: string; sandwichPortion: number } {
  const charge = entry.derivedCharge;
  if (!charge || charge.status !== 'active') return { text: '—', sandwichPortion: 0 };
  if (charge.chargeKind === 'sunday_sandwich') {
    return {
      text: charge.isLop ? 'Sunday sandwich (LOP)' : 'Sunday sandwich',
      sandwichPortion: charge.portion || 1,
    };
  }
  if (charge.chargeKind === 'holiday_sandwich') {
    return {
      text: charge.isLop ? 'Holiday sandwich (LOP)' : 'Holiday sandwich',
      sandwichPortion: charge.portion || 1,
    };
  }
  return { text: '—', sandwichPortion: 0 };
}

function toReportRow(entry: MobileCalendarDayEntry): {
  row: AttendanceReportRow;
  leavePortion: number;
  lopPortion: number;
  sandwichPortion: number;
} {
  const leaveInfo = describeLeaveLop(entry);
  const sandwichInfo = describeSandwich(entry);
  const checkIn = entry.attendance?.clockInAt ? formatTime(entry.attendance.clockInAt) : '—';
  const checkOut = entry.attendance?.clockOutAt ? formatTime(entry.attendance.clockOutAt) : '—';
  const lateMinutes = entry.isLate ? entry.lateMinutes || 0 : 0;
  const workingMinutes = entry.workingMinutes || 0;

  return {
    row: {
      date: entry.dateKey,
      checkIn,
      checkOut,
      lateMinutes,
      status: entry.summaryLabel || (entry.isSunday ? 'Sunday Off' : '—'),
      leaveLop: leaveInfo.text,
      sandwich: sandwichInfo.text,
      workingMinutes,
    },
    leavePortion: leaveInfo.leavePortion,
    lopPortion: leaveInfo.lopPortion,
    sandwichPortion: sandwichInfo.sandwichPortion,
  };
}

function isRealReportDay(entry: MobileCalendarDayEntry): boolean {
  if (entry.isFuture) return false;
  if (entry.attendance?.clockInAt) return true;
  if (entry.leave) return true;
  if (entry.derivedCharge?.status === 'active') return true;
  if (entry.holiday) return true;
  if (entry.isSunday) return true;
  if (entry.summaryLabel === 'Absent' || entry.summaryLabel.startsWith('Absent ·')) return true;
  return false;
}

/**
 * Builds an attendance report strictly from the existing `buildMobileAttendanceMonthMap`
 * outputs across one or more months, filtered to `[startDate, endDate]`.
 * Recomputes summary totals across those exact filtered entries so totals and table rows
 * always agree without duplicating attendance/leave/sandwich rules.
 */
export function buildAttendanceRangeReportData(params: {
  monthModels: ReadonlyArray<MobileMonthCalendarModel>;
  startDate: string;
  endDate: string;
  employeeId: string;
  employeeName: string;
  generatedAtLabel?: string;
}): AttendanceReportData {
  const { monthModels, startDate, endDate, employeeId, employeeName, generatedAtLabel } = params;
  const byDate = new Map<string, MobileCalendarDayEntry>();
  for (const model of monthModels) {
    for (const [key, entry] of model.byDate.entries()) {
      if (key >= startDate && key <= endDate && !entry.isFuture) {
        byDate.set(key, entry);
      }
    }
  }

  const entries = [...byDate.values()].sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  const rows: AttendanceReportRow[] = [];
  const totals: AttendanceReportTotals = {
    presentDays: 0,
    lateDays: 0,
    absentDays: 0,
    leaveDays: 0,
    lopDays: 0,
    sandwichDays: 0,
    totalLateMinutes: 0,
    totalWorkingMinutes: 0,
  };

  for (const entry of entries) {
    if (!isRealReportDay(entry)) continue;
    const { row, leavePortion, lopPortion, sandwichPortion } = toReportRow(entry);

    if (entry.kind === 'worked' && entry.attendance?.clockInAt) {
      totals.presentDays += 1;
      if (entry.isLate) totals.lateDays += 1;
    } else if (
      entry.kind === 'absent' &&
      (entry.summaryLabel === 'Absent' || entry.summaryLabel.startsWith('Absent ·'))
    ) {
      totals.absentDays += 1;
    }

    totals.leaveDays = Math.round((totals.leaveDays + leavePortion) * 100) / 100;
    totals.lopDays = Math.round((totals.lopDays + lopPortion) * 100) / 100;
    totals.sandwichDays = Math.round((totals.sandwichDays + sandwichPortion) * 100) / 100;
    totals.totalLateMinutes += row.lateMinutes;
    totals.totalWorkingMinutes += row.workingMinutes;
    rows.push(row);
  }

  const periodLabel = formatDateRangeLabel(startDate, endDate);
  const startMonth = startDate.slice(0, 7);
  const endMonth = endDate.slice(0, 7);

  return {
    monthKey: startMonth === endMonth ? startMonth : `${startMonth}-to-${endMonth}`,
    monthLabel: periodLabel,
    startDate,
    endDate,
    periodLabel,
    generatedAtLabel,
    employeeId,
    employeeName,
    filenameBase: buildReportRangeFilename(employeeId, startDate, endDate),
    rows,
    totals,
  };
}

export function buildAttendanceReportData(params: {
  monthModel: MobileMonthCalendarModel;
  monthKey: string;
  employeeId: string;
  employeeName: string;
}): AttendanceReportData {
  const { monthModel, monthKey, employeeId, employeeName } = params;
  const entries = [...monthModel.byDate.values()].sort((a, b) => a.dateKey.localeCompare(b.dateKey));

  const rows: AttendanceReportRow[] = [];
  const totals: AttendanceReportTotals = {
    presentDays: monthModel.summary.present,
    lateDays: monthModel.summary.late,
    absentDays: monthModel.summary.absent,
    leaveDays: monthModel.summary.leave,
    lopDays: 0,
    sandwichDays: 0,
    totalLateMinutes: 0,
    totalWorkingMinutes: 0,
  };

  for (const entry of entries) {
    if (entry.isFuture) continue;
    const { row, lopPortion, sandwichPortion } = toReportRow(entry);

    totals.lopDays = Math.round((totals.lopDays + lopPortion) * 100) / 100;
    totals.sandwichDays = Math.round((totals.sandwichDays + sandwichPortion) * 100) / 100;
    totals.totalLateMinutes += row.lateMinutes;
    totals.totalWorkingMinutes += row.workingMinutes;

    rows.push(row);
  }

  return {
    monthKey,
    monthLabel: formatMonthLabel(monthKey, true),
    employeeId,
    employeeName,
    filenameBase: sanitizeReportFilename(employeeId, monthKey),
    rows,
    totals,
  };
}

export function buildAttendanceReportCsv(report: AttendanceReportData): string {
  const header = [
    'Date',
    'Check-in',
    'Check-out',
    'Late minutes',
    'Status',
    'Leave / LOP',
    'Sandwich days',
  ]
    .map(escapeQuotedCsv)
    .join(',');

  const body = report.rows.map((r) =>
    [
      r.date,
      r.checkIn,
      r.checkOut,
      r.lateMinutes,
      r.status,
      r.leaveLop,
      r.sandwich,
    ]
      .map(escapeQuotedCsv)
      .join(','),
  );

  const label = report.periodLabel ?? report.monthLabel;
  const totalsRow = [
    `Totals (${label})`,
    `Present: ${fmtDays(report.totals.presentDays)}`,
    `Absent: ${fmtDays(report.totals.absentDays)}`,
    report.totals.totalLateMinutes,
    `Late days: ${report.totals.lateDays}`,
    `Leave: ${fmtDays(report.totals.leaveDays)}d / LOP: ${fmtDays(report.totals.lopDays)}d`,
    `Sandwich: ${fmtDays(report.totals.sandwichDays)}d`,
  ]
    .map(escapeQuotedCsv)
    .join(',');

  return [header, ...body, totalsRow].join('\r\n');
}
