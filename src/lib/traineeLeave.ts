import type { DerivedLeaveDay } from '@/types';
import type { Policy } from './policies';
import { isDateKey } from './time';

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export interface ParsedDateKey {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
}

export function parseDateKey(dateKey: string): ParsedDateKey | null {
  if (!isDateKey(dateKey)) return null;
  const [y, m, d] = dateKey.split('-').map(Number);
  return { year: y, month: m, day: d };
}

export function daysInCalendarMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function formatDateKeyParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function formatShortDisplayDate(dateKey: string): string {
  const parts = parseDateKey(dateKey);
  if (!parts) return dateKey;
  return `${parts.day} ${SHORT_MONTHS[parts.month - 1]} ${parts.year}`;
}

/** Difference `endDate - startDate` in whole calendar days (IST date keys). */
export function diffCalendarDays(startDate: string, endDate: string): number {
  const a = parseDateKey(startDate);
  const b = parseDateKey(endDate);
  if (!a || !b) return 0;
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((msB - msA) / 86_400_000);
}

/**
 * Adds `monthsToAdd` calendar months to `joinedDate`, clamping the day of month to the last day of
 * the target month when the anniversary day does not exist (e.g. 31 Jan + 1 month -> 28 Feb / 29 Feb;
 * 29 Feb 2028 + 12 months -> 28 Feb 2029).
 */
export function addClampedMonths(joinedDate: string, monthsToAdd: number): string {
  const parts = parseDateKey(joinedDate);
  if (!parts) return joinedDate;
  if (monthsToAdd <= 0) return joinedDate;

  const totalZeroMonths = parts.year * 12 + (parts.month - 1) + monthsToAdd;
  const targetYear = Math.floor(totalZeroMonths / 12);
  const targetMonth = (totalZeroMonths % 12) + 1;
  const maxDay = daysInCalendarMonth(targetYear, targetMonth);
  const clampedDay = Math.min(parts.day, maxDay);
  return formatDateKeyParts(targetYear, targetMonth, clampedDay);
}

export interface TenureResult {
  kind: 'missing' | 'future' | 'active';
  joinedDate: string | null;
  today: string;
  months: number;
  days: number;
  totalDays: number;
  anchorDate: string | null;
  nextAnniversaryDate: string | null;
  daysLeftToNextMonth: number | null;
  /** Human-readable tenure text ("1 month 27 days", "2 months", "27 days", "0 days", "Starts on ...", "—"). */
  formatted: string;
}

export function formatTenureDuration(months: number, days: number): string {
  if (months <= 0 && days <= 0) return '0 days';
  const mText = months > 0 ? `${months} ${months === 1 ? 'month' : 'months'}` : '';
  const dText = days > 0 ? `${days} ${days === 1 ? 'day' : 'days'}` : '';
  if (mText && dText) return `${mText} ${dText}`;
  return mText || dText;
}

/**
 * Pure single-source-of-truth tenure calculation between two IST YYYY-MM-DD dates (M09E / M09F):
 * 1. `months = (todayYear - joinYear) * 12 + (todayMonth - joinMonth)` (minus 1 if `todayDay < joinDay`)
 * 2. `anchor = addClampedMonths(joinedDate, months)` (clamped to month end if needed)
 * 3. `days = today - anchor`, `totalDays = today - joinedDate`
 *
 * Clamping convention note: For `join 31 Jan` -> `today 28 Feb`, step 1 sees `28 < 31` so `months = 0`,
 * `anchor = 31 Jan`, and `days = 28` (`0 months 28 days`).
 */
export function tenure(joinedDate: string | null | undefined, today: string): TenureResult {
  const cleanJoin = joinedDate?.trim() || '';
  const jParts = parseDateKey(cleanJoin);
  const tParts = parseDateKey(today);

  if (!jParts || !tParts) {
    return {
      kind: 'missing',
      joinedDate: null,
      today,
      months: 0,
      days: 0,
      totalDays: 0,
      anchorDate: null,
      nextAnniversaryDate: null,
      daysLeftToNextMonth: null,
      formatted: '—',
    };
  }

  if (cleanJoin > today) {
    return {
      kind: 'future',
      joinedDate: cleanJoin,
      today,
      months: 0,
      days: 0,
      totalDays: 0,
      anchorDate: cleanJoin,
      nextAnniversaryDate: addClampedMonths(cleanJoin, 1),
      daysLeftToNextMonth: diffCalendarDays(today, cleanJoin),
      formatted: `Starts on ${formatShortDisplayDate(cleanJoin)}`,
    };
  }

  const rawMonths = (tParts.year - jParts.year) * 12 + (tParts.month - jParts.month);
  const months = Math.max(0, tParts.day < jParts.day ? rawMonths - 1 : rawMonths);
  const anchorDate = addClampedMonths(cleanJoin, months);
  const days = Math.max(0, diffCalendarDays(anchorDate, today));
  const totalDays = Math.max(0, diffCalendarDays(cleanJoin, today));

  let nextIdx = Math.max(1, months + 1);
  let nextAnniversaryDate = addClampedMonths(cleanJoin, nextIdx);
  while (nextAnniversaryDate <= today) {
    nextIdx += 1;
    nextAnniversaryDate = addClampedMonths(cleanJoin, nextIdx);
  }
  const daysLeftToNextMonth = Math.max(0, diffCalendarDays(today, nextAnniversaryDate));

  return {
    kind: 'active',
    joinedDate: cleanJoin,
    today,
    months,
    days,
    totalDays,
    anchorDate,
    nextAnniversaryDate,
    daysLeftToNextMonth,
    formatted: formatTenureDuration(months, days),
  };
}

const SHORT_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

function firstOfNextMonth(dateKey: string): string {
  const parts = parseDateKey(dateKey);
  if (!parts) return dateKey;
  const nextMonth = parts.month === 12 ? 1 : parts.month + 1;
  const nextYear = parts.month === 12 ? parts.year + 1 : parts.year;
  return formatDateKeyParts(nextYear, nextMonth, 1);
}

function monthFirstKey(dateKey: string): string {
  return `${dateKey.slice(0, 7)}-01`;
}

function formatMonthYearShort(dateKey: string): string {
  const parts = parseDateKey(dateKey);
  if (!parts) return dateKey;
  return `${SHORT_MONTH_NAMES[parts.month - 1]} ${parts.year}`;
}

/**
 * Returns every 1st-of-month trainee credit date (`YYYY-MM-01`) strictly after `joinedDate`'s
 * joining month that falls within `[year-01-01, maxDateInclusive]`.
 *
 * Joining month always gives 0 credit; +monthlyCredit is credited on the 1st of each later
 * calendar month, resetting per calendar year on 1 Jan.
 */
export function traineeCreditDatesForYear(
  joinedDate: string,
  year: number,
  maxDateInclusive: string,
): string[] {
  const jParts = parseDateKey(joinedDate);
  const mParts = parseDateKey(maxDateInclusive);
  if (!jParts || !mParts || joinedDate > maxDateInclusive) return [];

  const yearStart = formatDateKeyParts(year, 1, 1);
  const yearEnd = formatDateKeyParts(year, 12, 31);
  const upperBound = maxDateInclusive < yearEnd ? maxDateInclusive : yearEnd;
  if (upperBound < yearStart) return [];

  const firstAfterJoin = firstOfNextMonth(joinedDate);
  const startMonth = firstAfterJoin > yearStart ? firstAfterJoin : yearStart;
  const endMonth = monthFirstKey(upperBound);
  if (startMonth > endMonth) return [];

  const s = parseDateKey(startMonth)!;
  const e = parseDateKey(endMonth)!;
  const totalMonths = (e.year - s.year) * 12 + (e.month - s.month) + 1;
  const dates: string[] = [];
  for (let i = 0; i < totalMonths; i += 1) {
    const totalZero = s.year * 12 + (s.month - 1) + i;
    dates.push(formatDateKeyParts(Math.floor(totalZero / 12), (totalZero % 12) + 1, 1));
  }
  return dates;
}

export function traineeYearCreditMonths(joinedDate: string, today: string): number {
  const tParts = parseDateKey(today);
  if (!tParts) return 0;
  return traineeCreditDatesForYear(joinedDate, tParts.year, today).length;
}

/** Next upcoming 1st-of-month credit date strictly after both the joining month and `today`'s month. */
export function traineeNextCreditDate(joinedDate: string, today: string): string {
  const firstAfterJoin = firstOfNextMonth(joinedDate);
  const firstAfterToday = firstOfNextMonth(today);
  return firstAfterJoin > firstAfterToday ? firstAfterJoin : firstAfterToday;
}

/**
 * @deprecated Use `traineeYearCreditMonths` (calendar-month 1st rule with 1 Jan yearly reset).
 * Kept exported only as an alias for older tests if referenced directly.
 */
export function traineeCompletedMonths(joinedDate: string, today: string): number {
  return traineeYearCreditMonths(joinedDate, today);
}

export function isTraineePolicy(
  policy: Pick<Policy, 'employmentType' | 'name'> | null | undefined,
  fallbackEmploymentType?: string,
): boolean {
  if (policy) {
    if (policy.employmentType === 'Trainee') return true;
    if (/trainee/i.test(policy.name)) return true;
    return false;
  }
  return fallbackEmploymentType === 'Trainee';
}

export interface TraineeTimelineStep {
  id: string;
  date: string;
  title: string;
  subtitle: string;
  status: 'joined' | 'credited' | 'next' | 'upcoming';
  badgeText: string;
  creditAmount: number;
}

export interface TraineeLeaveCreditSummary {
  isTraineePolicy: true;
  policyName: string;
  joinedDate: string;
  monthlyCredit: number;
  completedMonths: number;
  earned: number;
  approvedUsed: number;
  pendingUsed: number;
  used: number;
  lopUsed: number;
  rawAvailable: number;
  available: number;
  nextCreditDate: string;
  daysUntilNextCredit: number;
  followingCreditDate: string;
  timeline: TraineeTimelineStep[];
  /** Latest 3 chronological rows for the Leave screen card (M05O). */
  latestTimeline: TraineeTimelineStep[];
}

export interface TraineeLeaveRequestLike {
  id?: string;
  status: string;
  duration: number;
  paidDays?: number;
  lopDays?: number;
  startDate?: string;
  dates?: string[];
  dayDetails?: ReadonlyArray<{ date: string; portion: number; isLop: boolean }>;
  leaveType?: string;
  leaveTypeName?: string;
  leaveTypeId?: string;
  countsTowardBalance?: boolean;
}

export interface TraineeCreditHistoryItem {
  id: string;
  date: string;
  kind: 'joined' | 'credit' | 'debit';
  title: string;
  subtitle: string;
  amountText: string;
  badgeText?: string;
}

export interface TraineeCreditsPageModel {
  availableYears: number[];
  summary: { earned: number; used: number; left: number };
  nextCredit: TraineeTimelineStep;
  byYear: Record<
    number,
    {
      summary: { earned: number; used: number; left: number };
      history: TraineeCreditHistoryItem[];
      comingUp: TraineeTimelineStep[];
    }
  >;
}

const cleanNum = (n: number): number => {
  const rounded = Math.round(n * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
};

const fmtDays = (n: number): string => (Number.isInteger(n) ? String(n) : String(cleanNum(n)));

export interface TraineeLeaveDisplay {
  usedText: string;
  earnedText: string;
  homeMetricText: string;
  leaveCardLabel: string;
  leaveCardValue: string;
  chipLabel: string;
  chipTone: 'green' | 'amber';
}

export function formatDerivedChargeSummaryLine(
  d: Pick<DerivedLeaveDay, 'chargeDate' | 'chargeKind' | 'paidPortion' | 'lopPortion'>,
): string {
  const parts = parseDateKey(d.chargeDate);
  const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
  const dateLabel = parts
    ? `${weekdayNames[new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay()]} ${parts.day} ${SHORT_MONTHS[parts.month - 1]}`
    : d.chargeDate;
  const kindTag =
    d.chargeKind === 'holiday_sandwich'
      ? 'holiday sandwich'
      : d.chargeKind === 'late_penalty'
        ? 'late penalty'
        : d.chargeKind === 'auto_half_day'
          ? 'auto half day'
          : d.chargeKind === 'absent_leave'
            ? 'absent as leave'
            : 'sandwich';
  if (d.lopPortion > 0 && d.paidPortion > 0) {
    return `${dateLabel}: ${fmtDays(d.paidPortion)}d paid + ${fmtDays(d.lopPortion)}d LOP (${kindTag})`;
  }
  if (d.lopPortion > 0) {
    return d.lopPortion === 1
      ? `${dateLabel}: LOP (${kindTag})`
      : `${dateLabel}: ${fmtDays(d.lopPortion)}d LOP (${kindTag})`;
  }
  return d.paidPortion === 1
    ? `${dateLabel}: 1 day paid (${kindTag})`
    : `${dateLabel}: ${fmtDays(d.paidPortion)}d paid (${kindTag})`;
}

export function formatDaysLeftLabel(days: number): string {
  const clean = Math.max(0, cleanNum(days));
  if (clean === 0) return '0 days left';
  return `${fmtDays(clean)} ${clean <= 1 ? 'day' : 'days'} left`;
}

export interface LeavePageHeroDisplay {
  ringRatioText: string;
  progress: number;
  yearLabel: string;
  daysLeftLabel: string;
  headline: string;
  subline: string;
  amberChip: string | null;
  earnedTile: string;
  usedTile: string;
}

/**
 * Presentation model for the Leave page's purple gradient hero card (M05R).
 * Reuses `useLeaveBalance` / `computeTraineeLeaveCredit` figures directly.
 */
export function formatLeavePageHeroDisplay(params: {
  used: number;
  earned: number;
  available: number;
  year: number;
  monthlyCredit?: number;
  nextCreditDateShort?: string | null;
}): LeavePageHeroDisplay {
  const used = cleanNum(Math.max(0, params.used));
  const earned = cleanNum(Math.max(0, params.earned));
  const available = cleanNum(Math.max(0, params.available));
  const monthlyCredit = cleanNum(Math.max(0, params.monthlyCredit ?? 1));

  const ringRatioText = `${fmtDays(used)}/${fmtDays(earned)}`;
  const progress = earned <= 0 ? 0 : Math.min(1, Math.max(0, used / earned));
  const daysLeftLabel = formatDaysLeftLabel(available);

  let headline = daysLeftLabel;
  let amberChip: string | null = null;

  if (earned <= 0) {
    headline = 'No leave yet';
    if (params.nextCreditDateShort) {
      amberChip = `First credit on ${params.nextCreditDateShort}`;
    }
  } else if (available <= 0) {
    headline = 'No leave left';
    if (params.nextCreditDateShort) {
      amberChip = `Next +${fmtDays(monthlyCredit)} on ${params.nextCreditDateShort}`;
    }
  }

  return {
    ringRatioText,
    progress,
    yearLabel: `Leave · ${params.year}`,
    daysLeftLabel,
    headline,
    subline: `Used ${fmtDays(used)} of ${fmtDays(earned)} earned days`,
    amberChip,
    earnedTile: `${fmtDays(earned)}d`,
    usedTile: `${fmtDays(used)}d`,
  };
}

/**
 * Single formatting helper shared by Home's Leave Balance card (M04M) and Leave page's summary card.
 * Example: used 1 of 2 -> "1 /2 used", "1 day left", "Leave used · 2026", "1 / 2 days".
 */
export function formatTraineeLeaveDisplay(
  credit: Pick<TraineeLeaveCreditSummary, 'used' | 'earned' | 'available'>,
  year: number,
): TraineeLeaveDisplay {
  const used = cleanNum(Math.max(0, credit.used));
  const earned = cleanNum(Math.max(0, credit.earned));
  const available = cleanNum(Math.max(0, credit.available));

  const usedText = fmtDays(used);
  const earnedText = fmtDays(earned);
  const availableText = fmtDays(available);

  const chipLabel =
    available <= 0
      ? 'No leave left'
      : `${availableText} ${available <= 1 ? 'day' : 'days'} left`;

  return {
    usedText,
    earnedText,
    homeMetricText: `${usedText} /${earnedText} used`,
    leaveCardLabel: `Leave used · ${year}`,
    leaveCardValue: `${usedText} / ${earnedText} ${earned === 1 ? 'day' : 'days'}`,
    chipLabel,
    chipTone: available > 0 ? 'green' : 'amber',
  };
}

function leaveDurationInYear(r: TraineeLeaveRequestLike, year: number): number {
  const prefix = `${year}-`;
  if (r.dayDetails && r.dayDetails.length > 0) {
    return cleanNum(
      r.dayDetails
        .filter((d) => !d.isLop && d.date.startsWith(prefix))
        .reduce((s, d) => s + cleanNum(d.portion), 0),
    );
  }
  if (typeof r.paidDays === 'number' && r.paidDays >= 0) {
    if (!r.startDate || r.startDate.startsWith(prefix)) {
      return cleanNum(r.paidDays);
    }
    return 0;
  }
  if (r.dates && r.dates.length > 0) {
    const perDay = r.leaveType === 'Half Day' ? 0.5 : (r.duration || 0) / r.dates.length;
    const inYear = r.dates.filter((d) => d.startsWith(prefix)).length;
    return cleanNum(inYear * perDay);
  }
  if (!r.startDate || r.startDate.startsWith(prefix)) {
    return cleanNum(r.duration || 0);
  }
  return 0;
}

export interface NextCreditCycleProgress {
  previousCreditDate: string;
  nextCreditDate: string;
  daysPassed: number;
  totalDays: number;
  daysRemaining: number;
  progressRatio: number;
}

/**
 * Computes progress through the current credit cycle for M05Y:
 * `daysPassed` since the last credit date (or joining date in the joining month) divided by `totalDays` until next credit.
 */
export function computeNextCreditCycleProgress(params: {
  joinedDate: string;
  today: string;
  nextCreditDate: string;
}): NextCreditCycleProgress {
  const { joinedDate, today, nextCreditDate } = params;
  const currentMonthStart = monthFirstKey(today);
  const previousCreditDate = joinedDate > currentMonthStart ? joinedDate : currentMonthStart;
  const totalDays = Math.max(1, diffCalendarDays(previousCreditDate, nextCreditDate));
  const daysRemaining = Math.max(0, diffCalendarDays(today, nextCreditDate));
  const daysPassed = Math.min(totalDays, Math.max(0, diffCalendarDays(previousCreditDate, today)));
  return {
    previousCreditDate,
    nextCreditDate,
    daysPassed,
    totalDays,
    daysRemaining,
    progressRatio: Math.min(1, Math.max(0, daysPassed / totalDays)),
  };
}

function leaveLopInYear(
  r: TraineeLeaveRequestLike,
  year: number,
  nonCountingLeaveTypeIds?: ReadonlySet<string>,
): number {
  const prefix = `${year}-`;
  const isExplicitLop =
    r.countsTowardBalance === false ||
    Boolean(r.leaveTypeId && nonCountingLeaveTypeIds?.has(r.leaveTypeId)) ||
    (typeof r.leaveTypeName === 'string' && /loss\s*of\s*pay|unpaid/i.test(r.leaveTypeName));

  if (r.dayDetails && r.dayDetails.length > 0) {
    return cleanNum(
      r.dayDetails
        .filter((d) => d.date.startsWith(prefix) && (isExplicitLop || d.isLop))
        .reduce((s, d) => s + cleanNum(d.portion), 0),
    );
  }
  if (isExplicitLop) {
    if (r.dates && r.dates.length > 0) {
      const perDay = r.leaveType === 'Half Day' ? 0.5 : (r.duration || 0) / r.dates.length;
      return cleanNum(r.dates.filter((d) => d.startsWith(prefix)).length * perDay);
    }
    return !r.startDate || r.startDate.startsWith(prefix) ? cleanNum(r.duration || 0) : 0;
  }
  if (typeof r.lopDays === 'number' && r.lopDays >= 0) {
    return !r.startDate || r.startDate.startsWith(prefix) ? cleanNum(r.lopDays) : 0;
  }
  return 0;
}

export function computeTraineeLeaveCredit(params: {
  joinedDate: string;
  today: string;
  monthlyCredit: number;
  policyName?: string;
  leaveRequests: readonly TraineeLeaveRequestLike[];
  derivedDays?: readonly DerivedLeaveDay[];
  nonCountingLeaveTypeIds?: ReadonlySet<string>;
}): TraineeLeaveCreditSummary {
  const {
    joinedDate,
    today,
    monthlyCredit,
    policyName = 'Trainee Default Policy',
    leaveRequests,
    derivedDays = [],
    nonCountingLeaveTypeIds,
  } = params;

  const todayYear = parseDateKey(today)?.year ?? Number(today.slice(0, 4));
  const yearPrefix = `${todayYear}-`;
  const yearCreditDates = traineeCreditDatesForYear(joinedDate, todayYear, today);
  const completedMonths = yearCreditDates.length;
  const earned = cleanNum(completedMonths * monthlyCredit);

  let approvedUsed = 0;
  let pendingUsed = 0;
  let lopUsed = 0;
  for (const r of leaveRequests) {
    if (r.status === 'approved' || r.status === 'recorded') {
      lopUsed += leaveLopInYear(r, todayYear, nonCountingLeaveTypeIds);
    }
    if (r.countsTowardBalance === false) continue;
    if (r.leaveTypeId && nonCountingLeaveTypeIds?.has(r.leaveTypeId)) continue;
    const yearDur = leaveDurationInYear(r, todayYear);
    if (yearDur <= 0) continue;
    if (r.status === 'approved' || r.status === 'recorded') {
      approvedUsed += yearDur;
    } else if (r.status === 'pending') {
      pendingUsed += yearDur;
    }
  }

  for (const d of derivedDays) {
    if (d.status !== 'active' || !d.chargeDate.startsWith(yearPrefix)) continue;
    approvedUsed += cleanNum(d.paidPortion || 0);
    lopUsed += cleanNum(d.lopPortion || 0);
  }

  approvedUsed = cleanNum(approvedUsed);
  pendingUsed = cleanNum(pendingUsed);
  lopUsed = cleanNum(lopUsed);
  const used = cleanNum(approvedUsed + pendingUsed);
  const rawAvailable = cleanNum(earned - used);
  const available = Math.max(0, rawAvailable);

  const nextCreditDate = traineeNextCreditDate(joinedDate, today);
  const followingCreditDate = firstOfNextMonth(nextCreditDate);
  const daysUntilNextCredit = Math.max(0, diffCalendarDays(today, nextCreditDate));

  const timeline: TraineeTimelineStep[] = [];
  if (joinedDate.startsWith(`${todayYear}-`)) {
    timeline.push({
      id: 'joined',
      date: joinedDate,
      title: 'Joined',
      subtitle: 'Joining month has 0 leave credit',
      status: 'joined',
      badgeText: 'Joined',
      creditAmount: 0,
    });
  }

  for (const creditDate of yearCreditDates) {
    timeline.push({
      id: `credit-${creditDate}`,
      date: creditDate,
      title: `${formatMonthYearShort(creditDate)} credit`,
      subtitle: `+${fmtDays(monthlyCredit)} ${monthlyCredit === 1 ? 'day' : 'days'} credited`,
      status: 'credited',
      badgeText: 'Credited',
      creditAmount: monthlyCredit,
    });
  }

  timeline.push({
    id: `next-${nextCreditDate}`,
    date: nextCreditDate,
    title: `${formatMonthYearShort(nextCreditDate)} credit`,
    subtitle: `+${fmtDays(monthlyCredit)} ${monthlyCredit === 1 ? 'day' : 'days'} on 1st`,
    status: 'next',
    badgeText:
      daysUntilNextCredit === 0
        ? 'Today'
        : `In ${daysUntilNextCredit} ${daysUntilNextCredit === 1 ? 'day' : 'days'}`,
    creditAmount: monthlyCredit,
  });

  timeline.push({
    id: `upcoming-${followingCreditDate}`,
    date: followingCreditDate,
    title: `${formatMonthYearShort(followingCreditDate)} credit`,
    subtitle: `+${fmtDays(monthlyCredit)} ${monthlyCredit === 1 ? 'day' : 'days'} scheduled`,
    status: 'upcoming',
    badgeText: 'Upcoming',
    creditAmount: monthlyCredit,
  });

  // Latest 3: last credited month, current credited month (or joined), and next credit on the 1st.
  const creditedRows = timeline.filter((s) => s.status === 'credited');
  const nextRow = timeline.find((s) => s.status === 'next')!;
  let latestTimeline: TraineeTimelineStep[];
  if (creditedRows.length >= 2) {
    latestTimeline = [
      creditedRows[creditedRows.length - 2],
      creditedRows[creditedRows.length - 1],
      nextRow,
    ];
  } else {
    const joinedRow = timeline.find((s) => s.status === 'joined');
    const pool = [...(joinedRow ? [joinedRow] : []), ...creditedRows, nextRow];
    if (pool.length < 3) {
      const upcomingRow = timeline.find((s) => s.status === 'upcoming');
      if (upcomingRow) pool.push(upcomingRow);
    }
    latestTimeline = pool.slice(-3);
  }

  return {
    isTraineePolicy: true,
    policyName,
    joinedDate,
    monthlyCredit,
    completedMonths,
    earned,
    approvedUsed,
    pendingUsed,
    used,
    lopUsed,
    rawAvailable,
    available,
    nextCreditDate,
    daysUntilNextCredit,
    followingCreditDate,
    timeline,
    latestTimeline,
  };
}

/** When false (default), unexcused absent days stay visible as outlined Absent and do not count as LOP. */
export const COUNT_UNEXCUSED_ABSENCE_AS_LOP = false;

export interface AttendanceSummaryCardsDisplay {
  leaveUsedText: string;
  leaveEarnedText: string;
  leaveText: string;
  lopText: string;
}

/**
 * Formats the Attendance page's Leave ("used/earned", e.g. "1/2", "1.5/2", "2/2")
 * and LOP (plain number, e.g. "0", "1", never a slash) summary cards.
 */
export function formatAttendanceSummaryCards(params: {
  used: number | null;
  earned: number | null;
  lopDays: number;
}): AttendanceSummaryCardsDisplay {
  const { used, earned, lopDays } = params;
  const leaveUsedText = used === null ? '—' : fmtDays(Math.max(0, cleanNum(used)));
  const leaveEarnedText = earned === null ? '—' : fmtDays(Math.max(0, cleanNum(earned)));
  const lopClean = Math.max(0, cleanNum(lopDays));
  const lopText = fmtDays(lopClean);
  return {
    leaveUsedText,
    leaveEarnedText,
    leaveText: `${leaveUsedText}/${leaveEarnedText}`,
    lopText,
  };
}

export interface LopLeaveAllocationResult {
  year: number;
  earned: number;
  totalLeaveDays: number;
  paidDays: number;
  totalLopDays: number;
  lopByDate: Map<string, number>;
  paidByDate: Map<string, number>;
}

function addCalendarDaysUtc(dateKey: string, offsetDays: number): string {
  const parts = parseDateKey(dateKey);
  if (!parts) return dateKey;
  const dt = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + offsetDays));
  return formatDateKeyParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

function expandLeaveRequestDatesForYear(
  r: TraineeLeaveRequestLike,
  year: number,
  offDates?: ReadonlySet<string>,
): Array<{ dateKey: string; portion: number }> {
  const prefix = `${year}-`;
  const isHalf = r.leaveType === 'Half Day' || cleanNum(r.duration || 0) === 0.5;

  if (r.dates && r.dates.length > 0) {
    const out: Array<{ dateKey: string; portion: number }> = [];
    for (const d of r.dates) {
      if (!d.startsWith(prefix)) continue;
      if (offDates?.has(d)) continue;
      out.push({ dateKey: d, portion: isHalf ? 0.5 : 1 });
    }
    return out;
  }

  if (!r.startDate) return [];
  if (isHalf) {
    if (!r.startDate.startsWith(prefix) || offDates?.has(r.startDate)) return [];
    return [{ dateKey: r.startDate, portion: 0.5 }];
  }

  const wholeDays = Math.max(1, Math.round(r.duration || 1));
  const out: Array<{ dateKey: string; portion: number }> = [];
  for (let i = 0; i < wholeDays; i += 1) {
    const d = addCalendarDaysUtc(r.startDate, i);
    if (!d.startsWith(prefix)) continue;
    if (offDates?.has(d)) continue;
    out.push({ dateKey: d, portion: 1 });
  }
  return out;
}

/**
 * Display-only LOP calculation for one calendar year (1 Jan to 31 Dec):
 * allocates approved + pending leave days in chronological date order against `earnedBalance` first;
 * any day (or 0.5 half-day) exceeding the earned pool becomes LOP.
 */
export function allocateLeaveYearWithLop(params: {
  year: number;
  earnedBalance: number;
  leaveRequests: readonly TraineeLeaveRequestLike[];
  derivedDays?: readonly DerivedLeaveDay[];
  nonCountingLeaveTypeIds?: ReadonlySet<string>;
  offDates?: ReadonlySet<string>;
  unexcusedAbsentDates?: readonly string[];
  countUnexcusedAbsenceAsLop?: boolean;
}): LopLeaveAllocationResult {
  const {
    year,
    earnedBalance,
    leaveRequests,
    derivedDays = [],
    nonCountingLeaveTypeIds,
    offDates,
    unexcusedAbsentDates,
    countUnexcusedAbsenceAsLop = COUNT_UNEXCUSED_ABSENCE_AS_LOP,
  } = params;

  const yearPrefix = `${year}-`;
  const earned = Math.max(0, cleanNum(earnedBalance));
  const lopByDate = new Map<string, number>();
  const paidByDate = new Map<string, number>();

  interface DayItem {
    dateKey: string;
    portion: number;
    statusRank: number;
    order: number;
  }

  const countedItems: DayItem[] = [];
  let paidDays = 0;
  let totalLopDays = 0;
  let preAllocatedPaid = 0;

  for (const d of derivedDays) {
    if (d.status !== 'active' || !d.chargeDate.startsWith(yearPrefix)) continue;
    if (d.paidPortion > 0) {
      paidByDate.set(d.chargeDate, cleanNum((paidByDate.get(d.chargeDate) ?? 0) + d.paidPortion));
      paidDays = cleanNum(paidDays + d.paidPortion);
      preAllocatedPaid = cleanNum(preAllocatedPaid + d.paidPortion);
    }
    if (d.lopPortion > 0) {
      lopByDate.set(d.chargeDate, cleanNum((lopByDate.get(d.chargeDate) ?? 0) + d.lopPortion));
      totalLopDays = cleanNum(totalLopDays + d.lopPortion);
    }
  }

  leaveRequests.forEach((r, idx) => {
    if (r.status !== 'approved' && r.status !== 'recorded' && r.status !== 'pending') return;
    const isExplicitUnpaid =
      r.countsTowardBalance === false ||
      Boolean(r.leaveTypeId && nonCountingLeaveTypeIds?.has(r.leaveTypeId)) ||
      (typeof r.leaveTypeName === 'string' && /loss\s*of\s*pay|unpaid/i.test(r.leaveTypeName));

    if (r.dayDetails && r.dayDetails.length > 0) {
      for (const detail of r.dayDetails) {
        if (!detail.date.startsWith(yearPrefix) || offDates?.has(detail.date)) continue;
        if (isExplicitUnpaid || detail.isLop) {
          const nextLop = cleanNum((lopByDate.get(detail.date) ?? 0) + detail.portion);
          lopByDate.set(detail.date, nextLop);
          totalLopDays = cleanNum(totalLopDays + detail.portion);
        } else if (r.status !== 'pending') {
          paidByDate.set(detail.date, cleanNum((paidByDate.get(detail.date) ?? 0) + detail.portion));
          paidDays = cleanNum(paidDays + detail.portion);
          preAllocatedPaid = cleanNum(preAllocatedPaid + detail.portion);
        } else {
          countedItems.push({
            dateKey: detail.date,
            portion: detail.portion,
            statusRank: 1,
            order: idx,
          });
        }
      }
      return;
    }

    const expanded = expandLeaveRequestDatesForYear(r, year, offDates);
    for (const item of expanded) {
      if (isExplicitUnpaid) {
        const nextLop = cleanNum((lopByDate.get(item.dateKey) ?? 0) + item.portion);
        lopByDate.set(item.dateKey, nextLop);
        totalLopDays = cleanNum(totalLopDays + item.portion);
      } else {
        countedItems.push({
          dateKey: item.dateKey,
          portion: item.portion,
          statusRank: r.status === 'pending' ? 1 : 0,
          order: idx,
        });
      }
    }
  });

  countedItems.sort(
    (a, b) => a.dateKey.localeCompare(b.dateKey) || a.statusRank - b.statusRank || a.order - b.order,
  );

  let remaining = Math.max(0, cleanNum(earned - preAllocatedPaid));
  for (const item of countedItems) {
    const paid = cleanNum(Math.min(item.portion, remaining));
    const lop = cleanNum(item.portion - paid);
    remaining = cleanNum(Math.max(0, remaining - paid));

    if (paid > 0) {
      paidByDate.set(item.dateKey, cleanNum((paidByDate.get(item.dateKey) ?? 0) + paid));
      paidDays = cleanNum(paidDays + paid);
    }
    if (lop > 0) {
      lopByDate.set(item.dateKey, cleanNum((lopByDate.get(item.dateKey) ?? 0) + lop));
      totalLopDays = cleanNum(totalLopDays + lop);
    }
  }

  if (countUnexcusedAbsenceAsLop && unexcusedAbsentDates) {
    for (const dateKey of unexcusedAbsentDates) {
      if (!dateKey.startsWith(yearPrefix)) continue;
      if (lopByDate.has(dateKey) || paidByDate.has(dateKey)) continue;
      lopByDate.set(dateKey, 1);
      totalLopDays = cleanNum(totalLopDays + 1);
    }
  }

  return {
    year,
    earned,
    totalLeaveDays: cleanNum(paidDays + totalLopDays),
    paidDays,
    totalLopDays,
    lopByDate,
    paidByDate,
  };
}

export function sumLopDaysForMonth(lopByDate: ReadonlyMap<string, number>, monthKey: string): number {
  const prefix = `${monthKey}-`;
  let total = 0;
  for (const [dateKey, portion] of lopByDate.entries()) {
    if (dateKey.startsWith(prefix)) {
      total = cleanNum(total + portion);
    }
  }
  return total;
}

export function buildTraineeCreditsPageModel(params: {
  credit: TraineeLeaveCreditSummary;
  leaveRequests: readonly TraineeLeaveRequestLike[];
  derivedDays?: readonly DerivedLeaveDay[];
  nonCountingLeaveTypeIds?: ReadonlySet<string>;
  today: string;
}): TraineeCreditsPageModel {
  const { credit, leaveRequests, derivedDays = [], nonCountingLeaveTypeIds, today } = params;
  const thisYear = parseDateKey(today)?.year ?? Number(today.slice(0, 4));
  const nextYear = thisYear + 1;
  const joinYear = parseDateKey(credit.joinedDate)?.year ?? thisYear;

  // Build upcoming credits on the 1st of coming months (next credit + following 2 months).
  const futureCredits: TraineeTimelineStep[] = [];
  let cursorDate = credit.nextCreditDate;
  for (let offset = 1; offset <= 3; offset += 1) {
    const daysAway = Math.max(0, diffCalendarDays(today, cursorDate));
    futureCredits.push({
      id: `upcoming-${cursorDate}`,
      date: cursorDate,
      title: `${formatMonthYearShort(cursorDate)} credit`,
      subtitle: `+${fmtDays(credit.monthlyCredit)} ${credit.monthlyCredit === 1 ? 'day' : 'days'} scheduled`,
      status: offset === 1 ? 'next' : 'upcoming',
      badgeText:
        offset === 1
          ? daysAway === 0
            ? 'Today'
            : `In ${daysAway} ${daysAway === 1 ? 'day' : 'days'}`
          : 'Upcoming',
      creditAmount: credit.monthlyCredit,
    });
    cursorDate = firstOfNextMonth(cursorDate);
  }

  const allEvents: TraineeCreditHistoryItem[] = [
    {
      id: 'joined',
      date: credit.joinedDate,
      kind: 'joined',
      title: 'Joined',
      subtitle: `${formatShortDisplayDate(credit.joinedDate)} · No credit for joining month`,
      amountText: '0',
    },
  ];

  const creditedYears = new Set<number>([thisYear]);
  for (let y = joinYear; y <= thisYear; y += 1) {
    for (const cDate of traineeCreditDatesForYear(credit.joinedDate, y, today)) {
      creditedYears.add(y);
      allEvents.push({
        id: `credit-${cDate}`,
        date: cDate,
        kind: 'credit',
        title: `${formatMonthYearShort(cDate)} credit`,
        subtitle: `${formatShortDisplayDate(cDate)} · +${fmtDays(credit.monthlyCredit)} ${
          credit.monthlyCredit === 1 ? 'day' : 'days'
        } credited`,
        amountText: `+${fmtDays(credit.monthlyCredit)}`,
        badgeText: 'Credited',
      });
    }
  }

  leaveRequests.forEach((r, idx) => {
    if (r.countsTowardBalance === false) return;
    if (r.leaveTypeId && nonCountingLeaveTypeIds?.has(r.leaveTypeId)) return;
    if (r.status !== 'approved' && r.status !== 'recorded' && r.status !== 'pending') return;
    const paidDur = cleanNum(
      typeof r.paidDays === 'number'
        ? r.paidDays
        : r.dayDetails && r.dayDetails.length > 0
          ? r.dayDetails.filter((d) => !d.isLop).reduce((s, d) => s + cleanNum(d.portion), 0)
          : r.duration || 0,
    );
    if (paidDur <= 0) return;
    const dateKey = r.startDate || today;
    const typeName = r.leaveTypeName || r.leaveType || 'Leave';
    const dayWord = paidDur === 1 ? 'day' : 'days';
    allEvents.push({
      id: r.id ? `debit-${r.id}` : `debit-${idx}-${dateKey}`,
      date: dateKey,
      kind: 'debit',
      title: `${formatShortDisplayDate(dateKey)}, ${typeName}, ${fmtDays(paidDur)} ${dayWord} used`,
      subtitle: 'Applied',
      amountText: `-${fmtDays(paidDur)}`,
      badgeText: undefined,
    });
  });

  for (const d of derivedDays) {
    if (d.status !== 'active' || d.paidPortion <= 0) continue;
    const paidDur = cleanNum(d.paidPortion);
    const dayWord = paidDur === 1 ? 'day' : 'days';
    const derivedLabel =
      d.chargeKind === 'holiday_sandwich'
        ? 'Holiday sandwich'
        : d.chargeKind === 'late_penalty'
          ? 'Late penalty'
          : d.chargeKind === 'auto_half_day'
            ? 'Auto half day'
            : d.chargeKind === 'absent_leave'
              ? 'Absent as leave'
              : 'Sunday sandwich';
    allEvents.push({
      id: `debit-derived-${d.id}`,
      date: d.chargeDate,
      kind: 'debit',
      title: `${formatShortDisplayDate(d.chargeDate)}, ${derivedLabel}, ${fmtDays(paidDur)} ${dayWord} used`,
      subtitle: d.reasonText || derivedLabel,
      amountText: `-${fmtDays(paidDur)}`,
      badgeText: undefined,
    });
  }

  allEvents.sort((a, b) => a.date.localeCompare(b.date));

  const nextYearHasAnyCredit =
    allEvents.some((e) => e.kind === 'credit' && e.date.startsWith(`${nextYear}-`)) ||
    futureCredits.some((c) => c.date.startsWith(`${nextYear}-`));

  const availableYears = nextYearHasAnyCredit ? [thisYear, nextYear] : [thisYear];
  const byYear: TraineeCreditsPageModel['byYear'] = {};

  for (const yr of availableYears) {
    const prefix = `${yr}-`;
    const history = allEvents.filter((e) => e.date.startsWith(prefix));
    const comingUp = futureCredits.filter((c) => c.date.startsWith(prefix));
    const yrEarned = cleanNum(traineeCreditDatesForYear(credit.joinedDate, yr, today).length * credit.monthlyCredit);
    let yrUsed = 0;
    for (const r of leaveRequests) {
      if (r.countsTowardBalance === false) continue;
      if (r.leaveTypeId && nonCountingLeaveTypeIds?.has(r.leaveTypeId)) continue;
      if (r.status !== 'approved' && r.status !== 'recorded' && r.status !== 'pending') continue;
      yrUsed += leaveDurationInYear(r, yr);
    }
    for (const d of derivedDays) {
      if (d.status === 'active' && d.chargeDate.startsWith(prefix) && d.paidPortion > 0) {
        yrUsed += cleanNum(d.paidPortion);
      }
    }
    yrUsed = cleanNum(yrUsed);
    byYear[yr] = {
      summary: {
        earned: yrEarned,
        used: yrUsed,
        left: Math.max(0, cleanNum(yrEarned - yrUsed)),
      },
      history,
      comingUp,
    };
  }

  return {
    availableYears,
    summary: {
      earned: credit.earned,
      used: credit.used,
      left: credit.available,
    },
    nextCredit: futureCredits[0],
    byYear,
  };
}
