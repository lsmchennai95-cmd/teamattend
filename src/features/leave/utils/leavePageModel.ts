import { computeRefundablePaidDays } from '@/lib/leaveRules';
import { addDays, addMonths, isDateKey, monthOfKey, weekdayOfKey } from '@/lib/time';
import type { DerivedLeaveDay, LeaveRecord, LeaveTypeOption } from '@/types';
import type { WithId } from '@/services/supabase/realtime';

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const FULL_MONTHS = [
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
const SHORT_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export type LeaveFilterTab = 'upcoming' | 'past' | 'cancelled';

export interface LeaveDayRowModel {
  dateKey: string;
  weekdayShort: string;
  dayNum: string;
  fullDateLabel: string;
  source: 'requested' | 'holiday_sandwich' | 'sunday_sandwich' | 'late_penalty' | 'auto_half_day' | 'absent_leave';
  subtitle: string;
  portion: number;
  paidPortion: number;
  lopPortion: number;
  tileTone:
    | 'paid_leave'
    | 'lop'
    | 'holiday_sandwich_leave'
    | 'holiday_sandwich_lop'
    | 'sandwich_leave'
    | 'sandwich_lop';
  chipTone: 'paid' | 'lop' | 'split';
  chipLabel: string;
}

export interface LeaveRequestCardModel {
  record: WithId<LeaveRecord>;
  isCancelled: boolean;
  effectiveStart: string;
  effectiveEnd: string;
  monthKey: string;
  rangeTitle: string;
  requestedDays: number;
  addedByPolicyDays: number;
  totalDays: number;
  paidDays: number;
  lopDays: number;
  refundedDays: number;
  summarySubtitle: string;
  statusLabel: 'Applied' | 'Approved' | 'Completed' | 'Cancelled' | 'Pending';
  dayRows: LeaveDayRowModel[];
  linkedDerivedDays: WithId<DerivedLeaveDay>[];
}

export interface MonthLeaveBreakdown {
  monthKey: string;
  monthLabel: string;
  paidLeaveDays: number;
  sandwichDays: number;
  lopDays: number;
  totalDaysOff: number;
  paidPct: number;
  sandwichPct: number;
  lopPct: number;
}

export interface LeaveMonthGroup {
  monthKey: string;
  monthHeading: string;
  cards: LeaveRequestCardModel[];
  isEmptyNextMonth?: boolean;
  emptyMessage?: string;
}

export function fmtLeaveNum(n: number): string {
  const clean = Math.round(n * 100) / 100;
  return Number.isInteger(clean) ? String(clean) : String(clean);
}

function dayWord(n: number): string {
  return Math.abs(Math.round(n * 100) / 100) === 1 ? 'day' : 'days';
}

function parseKeyParts(dateKey: string): { year: number; month: number; day: number } | null {
  if (!isDateKey(dateKey)) return null;
  const [y, m, d] = dateKey.split('-').map(Number);
  return { year: y, month: m, day: d };
}

export function formatMonthHeadingUpper(monthKey: string): string {
  const [yStr, mStr] = monthKey.split('-');
  const mIdx = Number(mStr) - 1;
  const name = FULL_MONTHS[mIdx] ?? monthKey;
  return `${name.toUpperCase()} ${yStr}`;
}

export function formatMonthTitle(monthKey: string): string {
  const [yStr, mStr] = monthKey.split('-');
  const mIdx = Number(mStr) - 1;
  const name = FULL_MONTHS[mIdx] ?? monthKey;
  return `${name} ${yStr}`;
}

export function formatTileDateInfo(dateKey: string): {
  weekdayShort: string;
  dayNum: string;
  fullDateLabel: string;
} {
  const p = parseKeyParts(dateKey);
  if (!p) return { weekdayShort: '', dayNum: dateKey, fullDateLabel: dateKey };
  const wd = SHORT_WEEKDAYS[weekdayOfKey(dateKey)] ?? '';
  const mon = SHORT_MONTHS[p.month - 1] ?? '';
  return {
    weekdayShort: wd,
    dayNum: String(p.day),
    fullDateLabel: `${wd} ${p.day} ${mon}`,
  };
}

export function formatRangeTitle(startKey: string, endKey: string): string {
  const s = parseKeyParts(startKey);
  const e = parseKeyParts(endKey || startKey);
  if (!s) return startKey;
  const sWd = SHORT_WEEKDAYS[weekdayOfKey(startKey)] ?? '';
  const sMon = SHORT_MONTHS[s.month - 1] ?? '';
  if (!e || startKey === endKey) {
    return `${sWd} ${s.day} ${sMon}`;
  }
  const eWd = SHORT_WEEKDAYS[weekdayOfKey(endKey)] ?? '';
  const eMon = SHORT_MONTHS[e.month - 1] ?? '';
  if (s.year === e.year && s.month === e.month) {
    return `${sWd} ${s.day} - ${eWd} ${e.day} ${eMon}`;
  }
  return `${sWd} ${s.day} ${sMon} - ${eWd} ${e.day} ${eMon}`;
}

function isExplicitLopRecord(r: LeaveRecord, leaveTypeById?: ReadonlyMap<string, LeaveTypeOption>): boolean {
  const lt = r.leaveTypeId ? leaveTypeById?.get(r.leaveTypeId) : undefined;
  return (
    lt?.countsTowardBalance === false ||
    Boolean(r.leaveTypeName && /loss\s*of\s*pay|unpaid/i.test(r.leaveTypeName))
  );
}

function expandRequestedRows(
  r: LeaveRecord,
  leaveTypeById?: ReadonlyMap<string, LeaveTypeOption>,
): Array<{ dateKey: string; portion: number; isLop: boolean }> {
  const explicitLop = isExplicitLopRecord(r, leaveTypeById);
  if (r.dayDetails && r.dayDetails.length > 0) {
    return r.dayDetails.map((d) => ({
      dateKey: d.date,
      portion: Math.round(d.portion * 100) / 100,
      isLop: explicitLop || d.isLop,
    }));
  }

  const isHalf = r.leaveType === 'Half Day' || r.duration === 0.5;
  const baseDates =
    r.dates && r.dates.length > 0
      ? [...r.dates]
      : (() => {
          if (isHalf || !r.endDate || r.endDate === r.startDate) return [r.startDate];
          const out: string[] = [];
          let cur = r.startDate;
          let guard = 0;
          while (cur <= r.endDate && guard < 40) {
            if (weekdayOfKey(cur) !== 0) out.push(cur);
            cur = addDays(cur, 1);
            guard += 1;
          }
          return out.length > 0 ? out : [r.startDate];
        })();

  const portionEach = isHalf ? 0.5 : 1;
  if (explicitLop) {
    return baseDates.map((dateKey) => ({ dateKey, portion: portionEach, isLop: true }));
  }

  const totalReq = baseDates.length * portionEach;
  const paidBudget =
    typeof r.paidDays === 'number'
      ? Math.max(0, r.paidDays)
      : typeof r.lopDays === 'number'
        ? Math.max(0, totalReq - r.lopDays)
        : totalReq;

  let remainingPaid = paidBudget;
  return baseDates.map((dateKey) => {
    const paidPortion = remainingPaid >= portionEach ? portionEach : 0;
    remainingPaid = Math.round((remainingPaid - paidPortion) * 100) / 100;
    return {
      dateKey,
      portion: portionEach,
      isLop: paidPortion === 0,
    };
  });
}

function requestedSubtitle(r: LeaveRecord): string {
  if (r.leaveType === 'Half Day' || r.duration === 0.5) {
    const half = r.session === 'pm' ? 'Afternoon (PM)' : r.session === 'am' ? 'Morning (AM)' : 'Half day';
    return `${half} · requested`;
  }
  return 'Full day · requested';
}

function buildRequestedDayRow(
  dateKey: string,
  portion: number,
  isLop: boolean,
  subtitle: string,
): LeaveDayRowModel {
  const { weekdayShort, dayNum, fullDateLabel } = formatTileDateInfo(dateKey);
  const paidPortion = isLop ? 0 : portion;
  const lopPortion = isLop ? portion : 0;
  return {
    dateKey,
    weekdayShort,
    dayNum,
    fullDateLabel,
    source: 'requested',
    subtitle,
    portion,
    paidPortion,
    lopPortion,
    tileTone: isLop ? 'lop' : 'paid_leave',
    chipTone: isLop ? 'lop' : 'paid',
    chipLabel: `${isLop ? 'LOP' : 'Paid'} · ${fmtLeaveNum(portion)}d`,
  };
}

function buildDerivedDayRow(d: WithId<DerivedLeaveDay>): LeaveDayRowModel {
  const { weekdayShort, dayNum, fullDateLabel } = formatTileDateInfo(d.chargeDate);
  const isHol = d.chargeKind === 'holiday_sandwich';
  const isLate = d.chargeKind === 'late_penalty';
  const isAutoHalf = d.chargeKind === 'auto_half_day';
  const isAbsentLeave = d.chargeKind === 'absent_leave';
  const subtitle = isAutoHalf
    ? 'Half day · from your leave balance'
    : isAbsentLeave
      ? 'Absent · counted as leave'
      : isHol
        ? 'Holiday sandwich · auto-added'
        : isLate
          ? 'Late penalty · auto-added'
          : 'Sunday sandwich · auto-added';

  const hasLop = d.lopPortion > 0;
  const hasPaid = d.paidPortion > 0;

  let tileTone: LeaveDayRowModel['tileTone'];
  if (hasLop) {
    tileTone = isHol ? 'holiday_sandwich_lop' : 'sandwich_lop';
  } else if (isHol) {
    tileTone = 'holiday_sandwich_leave';
  } else {
    tileTone = 'sandwich_leave';
  }

  let chipTone: LeaveDayRowModel['chipTone'];
  let chipLabel: string;
  if (hasPaid && hasLop) {
    chipTone = 'split';
    chipLabel = `Paid ${fmtLeaveNum(d.paidPortion)}d · LOP ${fmtLeaveNum(d.lopPortion)}d`;
  } else if (hasLop) {
    chipTone = 'lop';
    chipLabel = `LOP · ${fmtLeaveNum(d.lopPortion)}d`;
  } else {
    chipTone = 'paid';
    chipLabel = `Paid · ${fmtLeaveNum(d.paidPortion)}d`;
  }

  return {
    dateKey: d.chargeDate,
    weekdayShort,
    dayNum,
    fullDateLabel,
    source: d.chargeKind,
    subtitle,
    portion: Math.round(d.portion * 100) / 100,
    paidPortion: Math.round(d.paidPortion * 100) / 100,
    lopPortion: Math.round(d.lopPortion * 100) / 100,
    tileTone,
    chipTone,
    chipLabel,
  };
}

export function buildLeaveRequestCardModel(params: {
  record: WithId<LeaveRecord>;
  derivedDays: readonly WithId<DerivedLeaveDay>[];
  today: string;
  leaveTypeById?: ReadonlyMap<string, LeaveTypeOption>;
}): LeaveRequestCardModel {
  const { record, derivedDays, today, leaveTypeById } = params;
  const isCancelled = record.status === 'cancelled';

  const reqSub = requestedSubtitle(record);
  const requestedExpanded = expandRequestedRows(record, leaveTypeById);
  const reqRows = requestedExpanded.map((item) =>
    buildRequestedDayRow(item.dateKey, item.portion, item.isLop, reqSub),
  );

  const linkedDerivedDays = isCancelled
    ? []
    : derivedDays
        .filter((d) => d.status === 'active' && d.sourceRequestIds.includes(record.id))
        .sort((a, b) => a.chargeDate.localeCompare(b.chargeDate));

  const derivedRows = linkedDerivedDays.map(buildDerivedDayRow);
  const dayRows = [...reqRows, ...derivedRows].sort((a, b) => a.dateKey.localeCompare(b.dateKey));

  const effectiveStart = dayRows[0]?.dateKey ?? record.startDate;
  const effectiveEnd = dayRows[dayRows.length - 1]?.dateKey ?? (record.endDate || record.startDate);

  const requestedDays = Math.round(reqRows.reduce((s, r) => s + r.portion, 0) * 100) / 100;
  const addedByPolicyDays = Math.round(derivedRows.reduce((s, d) => s + d.portion, 0) * 100) / 100;
  const totalDays = Math.round((requestedDays + addedByPolicyDays) * 100) / 100;
  const paidDays = Math.round(dayRows.reduce((s, x) => s + x.paidPortion, 0) * 100) / 100;
  const lopDays = Math.round(dayRows.reduce((s, x) => s + x.lopPortion, 0) * 100) / 100;

  let summarySubtitle = `${fmtLeaveNum(totalDays)} ${dayWord(totalDays)}`;
  if (paidDays > 0 && lopDays > 0) {
    summarySubtitle += ` · ${fmtLeaveNum(paidDays)} paid + ${fmtLeaveNum(lopDays)} LOP`;
  } else if (lopDays > 0) {
    summarySubtitle += ` · ${fmtLeaveNum(lopDays)} LOP`;
  } else if (paidDays > 0) {
    summarySubtitle += ` · ${fmtLeaveNum(paidDays)} paid`;
  }

  const isPast = (record.endDate || record.startDate) < today;
  const statusLabel: LeaveRequestCardModel['statusLabel'] = isCancelled
    ? 'Cancelled'
    : isPast
      ? 'Completed'
      : record.status === 'pending'
        ? 'Pending'
        : 'Approved';

  return {
    record,
    isCancelled,
    effectiveStart,
    effectiveEnd,
    monthKey: monthOfKey(record.startDate),
    rangeTitle: formatRangeTitle(effectiveStart, effectiveEnd),
    requestedDays,
    addedByPolicyDays,
    totalDays,
    paidDays,
    lopDays,
    refundedDays: isCancelled ? computeRefundablePaidDays(record) : 0,
    summarySubtitle,
    statusLabel,
    dayRows,
    linkedDerivedDays,
  };
}

/**
 * Computes monthly Paid leave / Sandwich / Loss of pay totals from loaded requests and
 * active derived days in `monthKey` (each request day & unique active derived row counted once).
 */
export function computeMonthLeaveBreakdown(params: {
  monthKey: string;
  leaveRequests: readonly WithId<LeaveRecord>[];
  derivedDays: readonly WithId<DerivedLeaveDay>[];
  leaveTypeById?: ReadonlyMap<string, LeaveTypeOption>;
  derivedReadable?: boolean;
}): MonthLeaveBreakdown {
  const { monthKey, leaveRequests, derivedDays, leaveTypeById, derivedReadable = true } = params;
  const prefix = `${monthKey}-`;

  let paidLeaveDays = 0;
  let sandwichDays = 0;
  let lopDays = 0;

  for (const r of leaveRequests) {
    if (r.status !== 'approved' && r.status !== 'recorded' && r.status !== 'pending') continue;
    for (const item of expandRequestedRows(r, leaveTypeById)) {
      if (!item.dateKey.startsWith(prefix)) continue;
      if (item.isLop) {
        lopDays += item.portion;
      } else {
        paidLeaveDays += item.portion;
      }
    }
  }

  if (derivedReadable) {
    for (const d of derivedDays) {
      if (d.status !== 'active' || !d.chargeDate.startsWith(prefix)) continue;
      if (d.paidPortion > 0) sandwichDays += d.paidPortion;
      if (d.lopPortion > 0) lopDays += d.lopPortion;
    }
  }

  paidLeaveDays = Math.round(paidLeaveDays * 100) / 100;
  sandwichDays = Math.round(sandwichDays * 100) / 100;
  lopDays = Math.round(lopDays * 100) / 100;
  const totalDaysOff = Math.round((paidLeaveDays + sandwichDays + lopDays) * 100) / 100;

  return {
    monthKey,
    monthLabel: formatMonthTitle(monthKey),
    paidLeaveDays,
    sandwichDays,
    lopDays,
    totalDaysOff,
    paidPct: totalDaysOff > 0 ? Math.round((paidLeaveDays / totalDaysOff) * 1000) / 10 : 0,
    sandwichPct: totalDaysOff > 0 ? Math.round((sandwichDays / totalDaysOff) * 1000) / 10 : 0,
    lopPct: totalDaysOff > 0 ? Math.round((lopDays / totalDaysOff) * 1000) / 10 : 0,
  };
}

export function partitionLeaveCards(params: {
  cards: readonly LeaveRequestCardModel[];
  today: string;
}): {
  upcoming: LeaveRequestCardModel[];
  past: LeaveRequestCardModel[];
  cancelled: LeaveRequestCardModel[];
} {
  const { cards, today } = params;
  const upcoming: LeaveRequestCardModel[] = [];
  const past: LeaveRequestCardModel[] = [];
  const cancelled: LeaveRequestCardModel[] = [];

  for (const c of cards) {
    if (c.isCancelled) {
      cancelled.push(c);
      continue;
    }
    const reqEnd = c.record.endDate || c.record.startDate;
    if (reqEnd >= today) {
      upcoming.push(c);
    } else {
      past.push(c);
    }
  }

  upcoming.sort((a, b) => a.record.startDate.localeCompare(b.record.startDate));
  past.sort((a, b) => b.record.startDate.localeCompare(a.record.startDate));
  cancelled.sort((a, b) => b.record.startDate.localeCompare(a.record.startDate));

  return { upcoming, past, cancelled };
}

export function groupLeaveCardsByMonth(params: {
  cards: readonly LeaveRequestCardModel[];
  filter: LeaveFilterTab;
  today: string;
  nextMonthEmptyMessage?: string | null;
}): LeaveMonthGroup[] {
  const { cards, filter, today, nextMonthEmptyMessage } = params;
  const groups: LeaveMonthGroup[] = [];
  const byMonth = new Map<string, LeaveMonthGroup>();

  for (const card of cards) {
    let g = byMonth.get(card.monthKey);
    if (!g) {
      g = {
        monthKey: card.monthKey,
        monthHeading: formatMonthHeadingUpper(card.monthKey),
        cards: [],
      };
      byMonth.set(card.monthKey, g);
      groups.push(g);
    }
    g.cards.push(card);
  }

  if (filter === 'upcoming' && nextMonthEmptyMessage) {
    const nextMonthKey = addMonths(monthOfKey(today), 1);
    if (!byMonth.has(nextMonthKey)) {
      const nextGroup: LeaveMonthGroup = {
        monthKey: nextMonthKey,
        monthHeading: formatMonthHeadingUpper(nextMonthKey),
        cards: [],
        isEmptyNextMonth: true,
        emptyMessage: nextMonthEmptyMessage,
      };
      // Insert in chronological order for Upcoming view
      const insertIdx = groups.findIndex((g) => g.monthKey > nextMonthKey);
      if (insertIdx === -1) groups.push(nextGroup);
      else groups.splice(insertIdx, 0, nextGroup);
    }
  }

  return groups;
}
