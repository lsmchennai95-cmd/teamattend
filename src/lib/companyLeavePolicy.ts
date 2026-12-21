import { isDateKey, monthOfKey } from './time';

export type DeductionStep = 'balance' | 'lop';

export interface HalfDaySessionWindow {
  start: string;
  end: string;
}

export interface CompanyLeavePolicySettings {
  sunday_sandwich: {
    enabled: boolean;
    saturday_leave: boolean;
    monday_full: boolean;
    monday_first_half: boolean;
    monday_second_half: boolean;
    count_once: true;
  };
  holiday_sandwich: {
    enabled: boolean;
    day_before: boolean;
    day_after: boolean;
  };
  saturday: {
    start: string;
    end: string;
    full_day_leave_counts_as: number;
    allow_half_day: boolean;
  };
  late_penalty: {
    enabled: boolean;
    starts_at: number;
    deduction_per_late: number;
    count_from: string;
    resets_monthly: boolean;
    adds_sunday_on_sat_or_mon_morning: boolean;
  };
  deduction_order: [DeductionStep, DeductionStep];
  leave_types_covered: string[];
  half_day_sessions: {
    first: HalfDaySessionWindow;
    second: HalfDaySessionWindow;
  };
}

export interface CompanyLeavePolicyVersion {
  id: string;
  versionNumber: number;
  versionLabel: string;
  effectiveFrom: string;
  isActive: boolean;
  isInEffectOnDate: boolean;
  appliesTo: string;
  changeReason: string;
  createdBy: string | null;
  createdAt: string;
  settings: CompanyLeavePolicySettings;
  latestVersion?: {
    id: string;
    versionNumber: number;
    versionLabel: string;
    effectiveFrom: string;
    settings: CompanyLeavePolicySettings;
    changeReason: string;
    createdAt: string;
  } | null;
}

export interface CompanyPolicyDiffItem {
  key: string;
  label: string;
  before: string;
  after: string;
}

export const DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS: CompanyLeavePolicySettings = {
  sunday_sandwich: {
    enabled: true,
    saturday_leave: true,
    monday_full: true,
    monday_first_half: true,
    monday_second_half: false,
    count_once: true,
  },
  holiday_sandwich: {
    enabled: true,
    day_before: true,
    day_after: true,
  },
  saturday: {
    start: '10:00',
    end: '15:00',
    full_day_leave_counts_as: 1.0,
    allow_half_day: false,
  },
  late_penalty: {
    enabled: true,
    starts_at: 3,
    deduction_per_late: 0.5,
    count_from: '2026-12-21',
    resets_monthly: true,
    adds_sunday_on_sat_or_mon_morning: true,
  },
  deduction_order: ['balance', 'lop'],
  leave_types_covered: ['casual', 'sick'],
  half_day_sessions: {
    first: { start: '10:00', end: '15:00' },
    second: { start: '15:00', end: '19:00' },
  },
};

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function isRec(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

export function cloneCompanyLeavePolicySettings(
  s: CompanyLeavePolicySettings,
): CompanyLeavePolicySettings {
  return {
    sunday_sandwich: { ...s.sunday_sandwich, count_once: true },
    holiday_sandwich: { ...s.holiday_sandwich },
    saturday: { ...s.saturday },
    late_penalty: { ...s.late_penalty },
    deduction_order: [...s.deduction_order] as [DeductionStep, DeductionStep],
    leave_types_covered: [...s.leave_types_covered],
    half_day_sessions: {
      first: { ...s.half_day_sessions.first },
      second: { ...s.half_day_sessions.second },
    },
  };
}

export function normalizeCompanyLeavePolicySettings(
  raw: unknown,
): CompanyLeavePolicySettings {
  const def = DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS;
  const obj = isRec(raw) ? raw : {};
  const sun = isRec(obj.sunday_sandwich) ? obj.sunday_sandwich : {};
  const hol = isRec(obj.holiday_sandwich) ? obj.holiday_sandwich : {};
  const sat = isRec(obj.saturday) ? obj.saturday : {};
  const late = isRec(obj.late_penalty) ? obj.late_penalty : {};
  const sessions = isRec(obj.half_day_sessions) ? obj.half_day_sessions : {};
  const first = isRec(sessions.first) ? sessions.first : {};
  const second = isRec(sessions.second) ? sessions.second : {};

  const orderRaw = Array.isArray(obj.deduction_order) ? obj.deduction_order : def.deduction_order;
  const validOrder =
    orderRaw.length === 2 &&
    (orderRaw[0] === 'balance' || orderRaw[0] === 'lop') &&
    (orderRaw[1] === 'balance' || orderRaw[1] === 'lop') &&
    orderRaw[0] !== orderRaw[1]
      ? ([orderRaw[0], orderRaw[1]] as [DeductionStep, DeductionStep])
      : ([...def.deduction_order] as [DeductionStep, DeductionStep]);

  const coveredRaw = Array.isArray(obj.leave_types_covered)
    ? Array.from(
        new Set(
          obj.leave_types_covered.filter((x): x is string => typeof x === 'string' && x.trim().length > 0),
        ),
      )
    : [...def.leave_types_covered];

  const satWeight = Number(sat.full_day_leave_counts_as);
  const lateStarts = Number(late.starts_at);
  const lateDed = Number(late.deduction_per_late);

  return {
    sunday_sandwich: {
      enabled: typeof sun.enabled === 'boolean' ? sun.enabled : def.sunday_sandwich.enabled,
      saturday_leave:
        typeof sun.saturday_leave === 'boolean' ? sun.saturday_leave : def.sunday_sandwich.saturday_leave,
      monday_full:
        typeof sun.monday_full === 'boolean' ? sun.monday_full : def.sunday_sandwich.monday_full,
      monday_first_half:
        typeof sun.monday_first_half === 'boolean'
          ? sun.monday_first_half
          : def.sunday_sandwich.monday_first_half,
      monday_second_half:
        typeof sun.monday_second_half === 'boolean'
          ? sun.monday_second_half
          : def.sunday_sandwich.monday_second_half,
      count_once: true,
    },
    holiday_sandwich: {
      enabled: typeof hol.enabled === 'boolean' ? hol.enabled : def.holiday_sandwich.enabled,
      day_before: typeof hol.day_before === 'boolean' ? hol.day_before : def.holiday_sandwich.day_before,
      day_after: typeof hol.day_after === 'boolean' ? hol.day_after : def.holiday_sandwich.day_after,
    },
    saturday: {
      start: typeof sat.start === 'string' && HHMM_RE.test(sat.start) ? sat.start : def.saturday.start,
      end: typeof sat.end === 'string' && HHMM_RE.test(sat.end) ? sat.end : def.saturday.end,
      full_day_leave_counts_as:
        Number.isFinite(satWeight) && satWeight > 0 ? satWeight : def.saturday.full_day_leave_counts_as,
      allow_half_day:
        typeof sat.allow_half_day === 'boolean' ? sat.allow_half_day : def.saturday.allow_half_day,
    },
    late_penalty: {
      enabled: typeof late.enabled === 'boolean' ? late.enabled : def.late_penalty.enabled,
      starts_at:
        Number.isInteger(lateStarts) && lateStarts >= 1 && lateStarts <= 31
          ? lateStarts
          : def.late_penalty.starts_at,
      deduction_per_late:
        Number.isFinite(lateDed) && lateDed > 0 && lateDed <= 2
          ? lateDed
          : def.late_penalty.deduction_per_late,
      count_from: isDateKey(late.count_from) ? late.count_from : def.late_penalty.count_from,
      resets_monthly:
        typeof late.resets_monthly === 'boolean' ? late.resets_monthly : def.late_penalty.resets_monthly,
      adds_sunday_on_sat_or_mon_morning:
        typeof late.adds_sunday_on_sat_or_mon_morning === 'boolean'
          ? late.adds_sunday_on_sat_or_mon_morning
          : def.late_penalty.adds_sunday_on_sat_or_mon_morning,
    },
    deduction_order: validOrder,
    leave_types_covered: coveredRaw.length > 0 ? coveredRaw : [...def.leave_types_covered],
    half_day_sessions: {
      first: {
        start:
          typeof first.start === 'string' && HHMM_RE.test(first.start)
            ? first.start
            : def.half_day_sessions.first.start,
        end:
          typeof first.end === 'string' && HHMM_RE.test(first.end)
            ? first.end
            : def.half_day_sessions.first.end,
      },
      second: {
        start:
          typeof second.start === 'string' && HHMM_RE.test(second.start)
            ? second.start
            : def.half_day_sessions.second.start,
        end:
          typeof second.end === 'string' && HHMM_RE.test(second.end)
            ? second.end
            : def.half_day_sessions.second.end,
      },
    },
  };
}

export function validateCompanyLeavePolicySave(params: {
  settings: CompanyLeavePolicySettings;
  effectiveFrom: string;
  reason: string;
  today: string;
  lastClosedMonth?: string;
}): string[] {
  const { settings, effectiveFrom, reason, today, lastClosedMonth = '' } = params;
  const errors: string[] = [];

  if (!isDateKey(effectiveFrom)) {
    errors.push('Choose a valid effective date (YYYY-MM-DD).');
  } else {
    if (effectiveFrom < today) {
      errors.push('Effective date must be today or later.');
    }
    if (lastClosedMonth && monthOfKey(effectiveFrom) <= lastClosedMonth) {
      errors.push(`Effective date cannot be in closed month ${lastClosedMonth}.`);
    }
  }

  const trimmedReason = reason.trim();
  if (trimmedReason.length < 3 || trimmedReason.length > 300) {
    errors.push('Change reason must be between 3 and 300 characters.');
  }

  if (
    !HHMM_RE.test(settings.saturday.start) ||
    !HHMM_RE.test(settings.saturday.end) ||
    settings.saturday.end <= settings.saturday.start
  ) {
    errors.push('Saturday end time must be after start time.');
  }

  if (![0.5, 1, 1.5, 2].includes(settings.saturday.full_day_leave_counts_as)) {
    errors.push('Saturday full-day leave count must be 0.5, 1.0, 1.5, or 2.0.');
  }

  if (
    !Number.isInteger(settings.late_penalty.starts_at) ||
    settings.late_penalty.starts_at < 1 ||
    settings.late_penalty.starts_at > 31
  ) {
    errors.push('Late penalty threshold must be an integer between 1 and 31.');
  }

  if (
    !Number.isFinite(settings.late_penalty.deduction_per_late) ||
    settings.late_penalty.deduction_per_late <= 0 ||
    settings.late_penalty.deduction_per_late > 2
  ) {
    errors.push('Deduction per late must be greater than 0 and at most 2.0 days.');
  }

  if (!isDateKey(settings.late_penalty.count_from)) {
    errors.push('Choose a valid Late penalty count-from date.');
  }

  if (settings.leave_types_covered.length === 0) {
    errors.push('Select at least one covered leave type.');
  }

  if (
    !HHMM_RE.test(settings.half_day_sessions.first.start) ||
    !HHMM_RE.test(settings.half_day_sessions.first.end) ||
    settings.half_day_sessions.first.end <= settings.half_day_sessions.first.start ||
    !HHMM_RE.test(settings.half_day_sessions.second.start) ||
    !HHMM_RE.test(settings.half_day_sessions.second.end) ||
    settings.half_day_sessions.second.end <= settings.half_day_sessions.second.start
  ) {
    errors.push('Half-day session windows must have valid times with end after start.');
  }

  return errors;
}

const boolTxt = (b: boolean) => (b ? 'On' : 'Off');
const orderTxt = (o: ReadonlyArray<DeductionStep>) =>
  o.map((s) => (s === 'balance' ? 'Balance' : 'LOP')).join(' → ');

export function diffCompanyLeavePolicySettings(
  before: CompanyLeavePolicySettings,
  after: CompanyLeavePolicySettings,
): CompanyPolicyDiffItem[] {
  const diffs: CompanyPolicyDiffItem[] = [];
  const push = (key: string, label: string, b: string, a: string) => {
    if (b !== a) diffs.push({ key, label, before: b, after: a });
  };

  push('sunday_sandwich.enabled', 'Sunday sandwich', boolTxt(before.sunday_sandwich.enabled), boolTxt(after.sunday_sandwich.enabled));
  push(
    'sunday_sandwich.saturday_leave',
    'Sunday sandwich · Saturday leave',
    boolTxt(before.sunday_sandwich.saturday_leave),
    boolTxt(after.sunday_sandwich.saturday_leave),
  );
  push(
    'sunday_sandwich.monday_full',
    'Sunday sandwich · Monday full day',
    boolTxt(before.sunday_sandwich.monday_full),
    boolTxt(after.sunday_sandwich.monday_full),
  );
  push(
    'sunday_sandwich.monday_first_half',
    'Sunday sandwich · Monday first half',
    boolTxt(before.sunday_sandwich.monday_first_half),
    boolTxt(after.sunday_sandwich.monday_first_half),
  );
  push(
    'sunday_sandwich.monday_second_half',
    'Sunday sandwich · Monday second half',
    boolTxt(before.sunday_sandwich.monday_second_half),
    boolTxt(after.sunday_sandwich.monday_second_half),
  );

  push('holiday_sandwich.enabled', 'Holiday sandwich', boolTxt(before.holiday_sandwich.enabled), boolTxt(after.holiday_sandwich.enabled));
  push(
    'holiday_sandwich.day_before',
    'Holiday sandwich · Day before',
    boolTxt(before.holiday_sandwich.day_before),
    boolTxt(after.holiday_sandwich.day_before),
  );
  push(
    'holiday_sandwich.day_after',
    'Holiday sandwich · Day after',
    boolTxt(before.holiday_sandwich.day_after),
    boolTxt(after.holiday_sandwich.day_after),
  );

  push(
    'saturday.hours',
    'Saturday shift hours',
    `${before.saturday.start}–${before.saturday.end}`,
    `${after.saturday.start}–${after.saturday.end}`,
  );
  push(
    'saturday.full_day_leave_counts_as',
    'Saturday full-day weight',
    `${before.saturday.full_day_leave_counts_as} day`,
    `${after.saturday.full_day_leave_counts_as} day`,
  );
  push(
    'saturday.allow_half_day',
    'Saturday half-day leave',
    boolTxt(before.saturday.allow_half_day),
    boolTxt(after.saturday.allow_half_day),
  );

  push('late_penalty.enabled', 'Late penalty', boolTxt(before.late_penalty.enabled), boolTxt(after.late_penalty.enabled));
  push(
    'late_penalty.starts_at',
    'Late penalty starts at #',
    String(before.late_penalty.starts_at),
    String(after.late_penalty.starts_at),
  );
  push(
    'late_penalty.deduction_per_late',
    'Deduction per extra late',
    `${before.late_penalty.deduction_per_late} day`,
    `${after.late_penalty.deduction_per_late} day`,
  );
  push(
    'late_penalty.count_from',
    'Count lates from date',
    before.late_penalty.count_from,
    after.late_penalty.count_from,
  );
  push(
    'late_penalty.resets_monthly',
    'Late penalty resets monthly',
    boolTxt(before.late_penalty.resets_monthly),
    boolTxt(after.late_penalty.resets_monthly),
  );
  push(
    'late_penalty.adds_sunday_on_sat_or_mon_morning',
    'Late on Sat / Mon AM adds Sunday',
    boolTxt(before.late_penalty.adds_sunday_on_sat_or_mon_morning),
    boolTxt(after.late_penalty.adds_sunday_on_sat_or_mon_morning),
  );

  push('deduction_order', 'Deduction order', orderTxt(before.deduction_order), orderTxt(after.deduction_order));
  push(
    'leave_types_covered',
    'Leave types covered',
    [...before.leave_types_covered].sort().join(', '),
    [...after.leave_types_covered].sort().join(', '),
  );
  push(
    'half_day_sessions.first',
    'First half session',
    `${before.half_day_sessions.first.start}–${before.half_day_sessions.first.end}`,
    `${after.half_day_sessions.first.start}–${after.half_day_sessions.first.end}`,
  );
  push(
    'half_day_sessions.second',
    'Second half session',
    `${before.half_day_sessions.second.start}–${before.half_day_sessions.second.end}`,
    `${after.half_day_sessions.second.start}–${after.half_day_sessions.second.end}`,
  );

  return diffs;
}


export function isSaturdayDateKey(dateKey: string): boolean {
  if (!isDateKey(dateKey)) return false;
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 6;
}

export function rangeIncludesSaturday(startDate: string, endDate?: string): boolean {
  if (!isDateKey(startDate)) return false;
  const end = endDate && isDateKey(endDate) && endDate >= startDate ? endDate : startDate;
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ey, em, ed] = end.split('-').map(Number);
  const cur = new Date(Date.UTC(sy, sm - 1, sd));
  const stop = new Date(Date.UTC(ey, em - 1, ed));
  for (let i = 0; i < 32 && cur <= stop; i++) {
    if (cur.getUTCDay() === 6) return true;
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return false;
}

export interface ClientPolicyVersionInput {
  id: string | null;
  versionLabel: string;
  effectiveFrom: string;
  isActive?: boolean;
  settings: CompanyLeavePolicySettings;
}

export interface ClientSundayPlanResult {
  requestedDays: number;
  additionalSundayDays: number;
  additionalHolidayDays: number;
  totalDays: number;
  paidDays: number;
  requestedPaidDays: number;
  derivedPaidDays: number;
  lopDays: number;
  requestedLopDays: number;
  derivedLopDays: number;
  balanceAfter: number | null;
  hasSandwich: boolean;
  policyVersionLabel: string;
  policyEffectiveFrom: string;
  days: Array<{ date: string; kind: 'requested'; portion: number; paidPortion: number; lopPortion: number; isLop: boolean }>;
  sundays: Array<{
    date: string;
    portion: number;
    paidPortion: number;
    lopPortion: number;
    isLop: boolean;
    alreadyCharged: boolean;
    policyVersionId: string | null;
    reasonCode: string;
    reasonText: string;
  }>;
  holidays: Array<{
    date: string;
    portion: number;
    paidPortion: number;
    lopPortion: number;
    isLop: boolean;
    alreadyCharged: boolean;
    policyVersionId: string | null;
    reasonCode: string;
    reasonText: string;
  }>;
}

function addDaysUtcKey(dateKey: string, delta: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function dowUtcKey(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function resolveCompanyPolicyForDate(
  dateKey: string,
  versions: ReadonlyArray<ClientPolicyVersionInput>,
): ClientPolicyVersionInput | null {
  const candidates = versions
    .filter((v) => v.isActive !== false && v.effectiveFrom <= dateKey)
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
  return candidates[0] ?? null;
}

/**
 * Pure mirror of PostgreSQL `_plan_leave_and_sandwich()` for unit tests and local fallback preview.
 */
export function planSundaySandwichClient(params: {
  workingDays: ReadonlyArray<{ date: string }>;
  durationMode: 'full_day' | 'half_day' | 'multiple_days';
  session?: 'am' | 'pm' | null;
  availableBalance: number | null;
  countsTowardBalance: boolean;
  policyVersions: ReadonlyArray<ClientPolicyVersionInput>;
  holidayDates?: ReadonlyArray<{ date: string; name?: string; isOptional?: boolean; isActive?: boolean; approvalStatus?: string }>;
  alreadyChargedSundays?: ReadonlySet<string>;
  alreadyChargedHolidays?: ReadonlySet<string>;
  lastClosedMonth?: string;
}): ClientSundayPlanResult {
  const {
    workingDays,
    durationMode,
    session = null,
    availableBalance,
    countsTowardBalance,
    policyVersions,
    holidayDates = [],
    alreadyChargedSundays = new Set<string>(),
    alreadyChargedHolidays = new Set<string>(),
    lastClosedMonth = '',
  } = params;

  const firstWorking = workingDays[0]?.date;
  if (durationMode === 'half_day' && firstWorking && dowUtcKey(firstWorking) === 6) {
    const satPol = resolveCompanyPolicyForDate(firstWorking, policyVersions);
    if (!satPol?.settings.saturday.allow_half_day) {
      throw new Error('Half-day leave is not allowed on Saturdays under company leave policy.');
    }
  }

  // Saturday full-day leave ALWAYS counts as 1.0 full day regardless of half-day office hours.
  const requestedItems = workingDays.map((d) => ({
    date: d.date,
    portion: durationMode === 'half_day' ? 0.5 : 1.0,
  }));

  const dateSet = new Set(requestedItems.map((i) => i.date));
  const activeHolidayByDate = new Map<string, string>();
  for (const h of holidayDates) {
    if (h.isOptional) continue;
    if (h.isActive === false) continue;
    if (h.approvalStatus && h.approvalStatus !== 'approved') continue;
    if (!activeHolidayByDate.has(h.date)) {
      activeHolidayByDate.set(h.date, h.name || 'Holiday');
    }
  }

  const isNonWorking = (dateKey: string): boolean =>
    dowUtcKey(dateKey) === 0 || activeHolidayByDate.has(dateKey);

  const walkBwd = durationMode !== 'half_day' || (session ?? 'am') === 'am';
  const walkFwd = durationMode !== 'half_day' || session === 'pm';
  const chainDates = new Set<string>();
  const bwdTouched = new Set<string>();
  const fwdTouched = new Set<string>();

  for (const item of requestedItems) {
    if (walkBwd) {
      for (let step = 1; step <= 31; step++) {
        const probe = addDaysUtcKey(item.date, -step);
        if (!isNonWorking(probe)) break;
        chainDates.add(probe);
        bwdTouched.add(probe);
      }
    } else if (durationMode === 'half_day' && session === 'pm' && dowUtcKey(item.date) === 1) {
      const sunProbe = addDaysUtcKey(item.date, -1);
      const sunPol = resolveCompanyPolicyForDate(sunProbe, policyVersions);
      if (sunPol?.settings.sunday_sandwich.enabled && sunPol.settings.sunday_sandwich.monday_second_half) {
        chainDates.add(sunProbe);
        bwdTouched.add(sunProbe);
      }
    }
    if (walkFwd) {
      for (let step = 1; step <= 31; step++) {
        const probe = addDaysUtcKey(item.date, step);
        if (!isNonWorking(probe)) break;
        chainDates.add(probe);
        fwdTouched.add(probe);
      }
    }
  }

  const rawSundays: Array<{
    date: string;
    portion: number;
    alreadyCharged: boolean;
    policyVersionId: string | null;
    reasonCode: string;
    reasonText: string;
    policyVersionLabel: string;
    policyEffectiveFrom: string;
  }> = [];

  const rawHolidays: Array<{
    date: string;
    portion: number;
    alreadyCharged: boolean;
    policyVersionId: string | null;
    reasonCode: string;
    reasonText: string;
    policyVersionLabel: string;
    policyEffectiveFrom: string;
  }> = [];

  const sortedChain = [...chainDates].sort();
  for (const dt of sortedChain) {
    if (lastClosedMonth && monthOfKey(dt) <= lastClosedMonth) continue;
    const pol = resolveCompanyPolicyForDate(dt, policyVersions);
    if (!pol) continue;

    if (dowUtcKey(dt) === 0) {
      const rules = pol.settings.sunday_sandwich;
      if (!rules.enabled) continue;

      const hasSat = dateSet.has(addDaysUtcKey(dt, -1));
      const hasMon = dateSet.has(addDaysUtcKey(dt, 1));
      let triggers = false;
      let reasonCode = '';
      let reasonText = '';

      if (hasSat && hasMon) {
        if (rules.saturday_leave || rules.monday_full) {
          triggers = true;
          reasonCode = 'sat_and_mon_leave';
          reasonText = 'Saturday and Monday leave applied — Sunday counted under company leave policy.';
        }
      } else if (hasSat) {
        if (rules.saturday_leave) {
          triggers = true;
          reasonCode = 'sat_leave';
          reasonText = 'Saturday leave applied — Sunday counted under company leave policy.';
        }
      } else if (hasMon) {
        if (durationMode !== 'half_day') {
          if (rules.monday_full) {
            triggers = true;
            reasonCode = 'mon_full_leave';
            reasonText = 'Monday leave applied — Sunday counted under company leave policy.';
          }
        } else if ((session ?? 'am') === 'am') {
          if (rules.monday_first_half) {
            triggers = true;
            reasonCode = 'mon_am_leave';
            reasonText = 'Monday first-half (AM) leave applied — Sunday counted under company leave policy.';
          }
        } else if (session === 'pm') {
          if (rules.monday_second_half) {
            triggers = true;
            reasonCode = 'mon_pm_leave';
            reasonText = 'Monday second-half (PM) leave applied — Sunday counted under company leave policy.';
          }
        }
      } else {
        triggers = true;
        reasonCode = 'holiday_chain_sunday';
        reasonText = 'Leave adjacent to non-working holiday chain — Sunday counted under company leave policy.';
      }

      if (!triggers) continue;
      rawSundays.push({
        date: dt,
        portion: 1.0,
        alreadyCharged: rules.count_once && (alreadyChargedSundays.has(dt) || alreadyChargedHolidays.has(dt)),
        policyVersionId: pol.id,
        reasonCode,
        reasonText,
        policyVersionLabel: pol.versionLabel,
        policyEffectiveFrom: pol.effectiveFrom,
      });
    } else if (activeHolidayByDate.has(dt)) {
      const hRules = pol.settings.holiday_sandwich;
      if (!hRules.enabled) continue;

      const hitBefore = hRules.day_before && fwdTouched.has(dt);
      const hitAfter = hRules.day_after && bwdTouched.has(dt);
      if (!hitBefore && !hitAfter) continue;

      const hName = activeHolidayByDate.get(dt) ?? 'Holiday';
      const reasonCode =
        hitBefore && hitAfter
          ? 'holiday_before_and_after'
          : hitBefore
            ? 'holiday_day_before'
            : 'holiday_day_after';
      const reasonText =
        hitBefore && hitAfter
          ? `Leave adjacent before and after ${hName} — holiday counted under company leave policy.`
          : hitBefore
            ? `Leave before ${hName} — holiday counted under company leave policy.`
            : `Leave after ${hName} — holiday counted under company leave policy.`;

      rawHolidays.push({
        date: dt,
        portion: 1.0,
        alreadyCharged: alreadyChargedHolidays.has(dt) || alreadyChargedSundays.has(dt),
        policyVersionId: pol.id,
        reasonCode,
        reasonText,
        policyVersionLabel: pol.versionLabel,
        policyEffectiveFrom: pol.effectiveFrom,
      });
    }
  }

  type TimelineItem =
    | { kind: 'requested'; date: string; portion: number }
    | {
        kind: 'sunday_sandwich' | 'holiday_sandwich';
        date: string;
        portion: number;
        alreadyCharged: boolean;
        policyVersionId: string | null;
        reasonCode: string;
        reasonText: string;
      };

  const merged: TimelineItem[] = [
    ...requestedItems.map((r) => ({ kind: 'requested' as const, date: r.date, portion: r.portion })),
    ...rawSundays.map((s) => ({
      kind: 'sunday_sandwich' as const,
      date: s.date,
      portion: s.portion,
      alreadyCharged: s.alreadyCharged,
      policyVersionId: s.policyVersionId,
      reasonCode: s.reasonCode,
      reasonText: s.reasonText,
    })),
    ...rawHolidays.map((h) => ({
      kind: 'holiday_sandwich' as const,
      date: h.date,
      portion: h.portion,
      alreadyCharged: h.alreadyCharged,
      policyVersionId: h.policyVersionId,
      reasonCode: h.reasonCode,
      reasonText: h.reasonText,
    })),
  ].sort((a, b) => {
    const aOrder = a.kind === 'requested' ? 0 : 1;
    const bOrder = b.kind === 'requested' ? 0 : 1;
    if (aOrder !== bOrder) return aOrder - bOrder;
    return a.date.localeCompare(b.date);
  });

  const availKnown = availableBalance !== null;
  let remaining = countsTowardBalance ? Math.max(0, availableBalance ?? 0) : 0;

  let requestedDays = 0;
  let additionalSundayDays = 0;
  let additionalHolidayDays = 0;
  let requestedPaidDays = 0;
  let requestedLopDays = 0;
  let derivedPaidDays = 0;
  let derivedLopDays = 0;
  const daysOut: ClientSundayPlanResult['days'] = [];
  const sundaysOut: ClientSundayPlanResult['sundays'] = [];
  const holidaysOut: ClientSundayPlanResult['holidays'] = [];

  for (const item of merged) {
    if (item.kind === 'sunday_sandwich' || item.kind === 'holiday_sandwich') {
      if (item.alreadyCharged) {
        const entry = {
          date: item.date,
          portion: item.portion,
          paidPortion: 0,
          lopPortion: 0,
          isLop: false,
          alreadyCharged: true,
          policyVersionId: item.policyVersionId,
          reasonCode: item.reasonCode,
          reasonText: item.reasonText,
        };
        if (item.kind === 'sunday_sandwich') sundaysOut.push(entry);
        else holidaysOut.push(entry);
        continue;
      }

      if (item.kind === 'sunday_sandwich') {
        additionalSundayDays = Math.round((additionalSundayDays + item.portion) * 100) / 100;
      } else {
        additionalHolidayDays = Math.round((additionalHolidayDays + item.portion) * 100) / 100;
      }

      let paid = item.portion;
      let lop = 0;
      if (!countsTowardBalance) {
        paid = 0;
        lop = item.portion;
      } else if (availKnown) {
        if (remaining >= 0.5) {
          paid = Math.min(item.portion, Math.floor(remaining * 2) / 2);
          lop = Math.round((item.portion - paid) * 100) / 100;
          remaining = Math.round((remaining - paid) * 100) / 100;
        } else {
          paid = 0;
          lop = item.portion;
        }
      }

      derivedPaidDays = Math.round((derivedPaidDays + paid) * 100) / 100;
      derivedLopDays = Math.round((derivedLopDays + lop) * 100) / 100;
      const entry = {
        date: item.date,
        portion: item.portion,
        paidPortion: paid,
        lopPortion: lop,
        isLop: lop > 0,
        alreadyCharged: false,
        policyVersionId: item.policyVersionId,
        reasonCode: item.reasonCode,
        reasonText: item.reasonText,
      };
      if (item.kind === 'sunday_sandwich') sundaysOut.push(entry);
      else holidaysOut.push(entry);
    } else {
      requestedDays = Math.round((requestedDays + item.portion) * 100) / 100;
      let paid = item.portion;
      let lop = 0;
      if (!countsTowardBalance) {
        paid = 0;
        lop = item.portion;
      } else if (availKnown) {
        // Supports partial 0.5 allocation on full days so 0.5-day balances are never stranded.
        if (remaining >= 0.5) {
          paid = Math.min(item.portion, Math.floor(remaining * 2) / 2);
          lop = Math.round((item.portion - paid) * 100) / 100;
          remaining = Math.round((remaining - paid) * 100) / 100;
        } else {
          paid = 0;
          lop = item.portion;
        }
      }

      requestedPaidDays = Math.round((requestedPaidDays + paid) * 100) / 100;
      requestedLopDays = Math.round((requestedLopDays + lop) * 100) / 100;
      daysOut.push({
        date: item.date,
        kind: 'requested',
        portion: item.portion,
        paidPortion: paid,
        lopPortion: lop,
        isLop: lop > 0,
      });
    }
  }

  const paidDays = Math.round((requestedPaidDays + derivedPaidDays) * 100) / 100;
  const lopDays = Math.round((requestedLopDays + derivedLopDays) * 100) / 100;
  const totalDays = Math.round((requestedDays + additionalSundayDays + additionalHolidayDays) * 100) / 100;
  const balanceAfter =
    availableBalance === null
      ? null
      : countsTowardBalance
        ? Math.max(0, Math.round((availableBalance - paidDays) * 100) / 100)
        : availableBalance;

  const fallbackPol = firstWorking ? resolveCompanyPolicyForDate(firstWorking, policyVersions) : null;
  const firstDerived = rawSundays[0] ?? rawHolidays[0];
  const displayPol = firstDerived
    ? {
        versionLabel: firstDerived.policyVersionLabel,
        effectiveFrom: firstDerived.policyEffectiveFrom,
      }
    : fallbackPol
      ? { versionLabel: fallbackPol.versionLabel, effectiveFrom: fallbackPol.effectiveFrom }
      : {
          versionLabel: policyVersions[0]?.versionLabel ?? '1.0',
          effectiveFrom: policyVersions[0]?.effectiveFrom ?? '2026-12-21',
        };

  return {
    requestedDays,
    additionalSundayDays,
    additionalHolidayDays,
    totalDays,
    paidDays,
    requestedPaidDays,
    derivedPaidDays,
    lopDays,
    requestedLopDays,
    derivedLopDays,
    balanceAfter,
    hasSandwich: additionalSundayDays + additionalHolidayDays > 0,
    policyVersionLabel: displayPol.versionLabel,
    policyEffectiveFrom: displayPol.effectiveFrom,
    days: daysOut,
    sundays: sundaysOut,
    holidays: holidaysOut,
  };
}

export interface ClientLatePenaltyResult {
  latePenalties: Array<{
    date: string;
    lateRank: number;
    portion: number;
    triggersSunday: boolean;
    sundayDate: string | null;
  }>;
  triggeredSundays: string[];
}

/**
 * Pure mirror of PostgreSQL `_recompute_employee_policy_charges` late-penalty ranking + Sat/Mon AM Sunday trigger.
 */
export function computeLatePenaltyClient(params: {
  attendances: ReadonlyArray<{ date: string; isLate: boolean; clockInTimeIst: string }>;
  approvedLeaveDates?: ReadonlySet<string>;
  holidayDates?: ReadonlySet<string>;
  policyVersions: ReadonlyArray<ClientPolicyVersionInput>;
}): ClientLatePenaltyResult {
  const {
    attendances,
    approvedLeaveDates = new Set<string>(),
    holidayDates = new Set<string>(),
    policyVersions,
  } = params;

  const sorted = attendances
    .filter(
      (a) =>
        a.isLate &&
        dowUtcKey(a.date) !== 0 &&
        !holidayDates.has(a.date) &&
        !approvedLeaveDates.has(a.date),
    )
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));

  let curBucket = '';
  let rank = 0;
  const latePenalties: ClientLatePenaltyResult['latePenalties'] = [];
  const sundaySet = new Set<string>();

  for (const a of sorted) {
    const pol = resolveCompanyPolicyForDate(a.date, policyVersions);
    if (!pol || !pol.settings.late_penalty.enabled) continue;
    const lp = pol.settings.late_penalty;
    const countFrom = lp.count_from || pol.effectiveFrom;
    if (a.date < countFrom) continue;

    const bucket = lp.resets_monthly ? monthOfKey(a.date) : 'cumulative';
    if (bucket !== curBucket) {
      curBucket = bucket;
      rank = 0;
    }
    rank += 1;

    if (rank >= lp.starts_at) {
      const dow = dowUtcKey(a.date);
      const secondStart = pol.settings.half_day_sessions.second.start || '15:00';
      let sundayDate: string | null = null;
      if (lp.adds_sunday_on_sat_or_mon_morning) {
        if (dow === 6) {
          sundayDate = addDaysUtcKey(a.date, 1);
        } else if (dow === 1 && a.clockInTimeIst < secondStart) {
          sundayDate = addDaysUtcKey(a.date, -1);
        }
      }
      if (sundayDate) sundaySet.add(sundayDate);
      latePenalties.push({
        date: a.date,
        lateRank: rank,
        portion: lp.deduction_per_late >= 1 ? 1.0 : 0.5,
        triggersSunday: sundayDate !== null,
        sundayDate,
      });
    }
  }

  return {
    latePenalties,
    triggeredSundays: [...sundaySet].sort(),
  };
}
