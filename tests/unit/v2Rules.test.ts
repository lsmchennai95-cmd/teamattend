import { describe, expect, it } from 'vitest';
import { dayType, evaluateDay, lateInfo, summarizeDays, workedTime, type HolidayMap } from '@/lib/attendanceRules';
import {
  ledgerIds,
  lateDeduction,
  liveBalance,
  monthlyAccrual,
  nextClosableMonth,
  openMonths,
  planMonthClose,
  type LedgerEntry,
} from '@/lib/ledger';
import {
  assertOpenMonth,
  findLeaveConflicts,
  LEAVE_LIMIT_MESSAGE,
  MAX_LEAVE_DAYS,
  planLeave,
  validateLeaveReason,
} from '@/lib/leaveRules';
import { leaveDaysByDate } from '@/services/leave/leaveUsage';
import { holidayMap, leaveDatesOf, normalizeProfile, attendanceView } from '@/lib/normalize';
import {
  DEFAULT_OFFICE_CONFIG,
  normalizeOfficeSettings,
  officeConfigToFirestore,
  validateOfficeConfig,
} from '@/lib/officeSettings';
import { can, capabilities, claimsFromToken } from '@/lib/permissions';
import {
  assignmentInForce,
  defaultEffectiveFrom,
  diffVersions,
  nextVersionId,
  normalizePolicy,
  normalizeVersion,
  validateEffectiveFrom,
  validateVersionInput,
  versionInForce,
} from '@/lib/policies';
import {
  addMonths,
  daysInclusive,
  eachDateKey,
  isDateKey,
  istDateKey,
  istInstant,
  istMinutesOfDay,
  istWeekday,
  monthLast,
  monthRange,
  weekdayOfKey,
} from '@/lib/time';
import type { Attendance } from '@/types';

const CONFIG = DEFAULT_OFFICE_CONFIG;
const NO_HOLIDAYS: HolidayMap = new Map();
const HOLIDAYS: HolidayMap = new Map([['2026-12-25', 'Christmas']]);
const at = (iso: string) => new Date(iso);
const MON = CONFIG.schedule[1];
const SAT = CONFIG.schedule[6];

describe('IST time helpers', () => {
  it('00:10 IST belongs to the IST date even though the UTC date is the previous day', () => {
    const d = at('2026-12-10T18:40:00Z'); // 00:10 IST on Dec 11
    expect(d.toISOString().slice(0, 10)).toBe('2026-12-10');
    expect(istDateKey(d)).toBe('2026-12-11');
  });
  it('23:50 IST keeps today’s IST date key', () => {
    const d = at('2026-12-10T18:20:00Z'); // 23:50 IST on Dec 10
    expect(istDateKey(d)).toBe('2026-12-10');
    expect(istMinutesOfDay(d)).toBe(23 * 60 + 50);
  });
  it('weekday in IST (Sunday 00:30 IST is Saturday in UTC)', () => {
    const d = at('2026-12-12T19:00:00Z');
    expect(istWeekday(d)).toBe(0);
    expect(weekdayOfKey('2026-12-13')).toBe(0);
  });
  it('validates and walks date and month keys', () => {
    expect(isDateKey('2026-02-29')).toBe(false);
    expect(isDateKey('2028-02-29')).toBe(true);
    expect(eachDateKey('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    expect(daysInclusive('2026-12-01', '2026-12-31')).toBe(31);
    expect(monthLast('2028-02')).toBe('2028-02-29');
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(monthRange('2026-11', '2027-01')).toEqual(['2026-11', '2026-12', '2027-01']);
  });
  it('istInstant converts IST wall time to the right instant', () =>
    expect(istInstant('2026-12-10', '10:00').toISOString()).toBe('2026-12-10T04:30:00.000Z'));
});

describe('office settings', () => {
  it('defaults: Mon–Fri 10–19 (60 min break), Sat 10–15, Sunday off, grace 15', () => {
    const c = normalizeOfficeSettings(null);
    expect(c.schedule[1]).toEqual({ working: true, start: '10:00', end: '19:00', breakMinutes: 60, graceMinutes: 15 });
    expect(c.schedule[6]).toMatchObject({ start: '10:00', end: '15:00', breakMinutes: 0 });
    expect(c.schedule[0].working).toBe(false);
    expect(c.employeesCanRecordOwnLeave).toBe(true);
  });
  it('legacy {lateAfter} doc keeps its cutoff as grace', () =>
    expect(normalizeOfficeSettings({ timezone: 'Asia/Kolkata', lateAfter: '10:30' }).schedule[1].graceMinutes).toBe(
      30,
    ));
  it('round-trips through the Firestore shape', () =>
    expect(normalizeOfficeSettings(officeConfigToFirestore(CONFIG))).toEqual(normalizeOfficeSettings(null)));
  it('Sunday can never become a working day; validation catches bad values', () => {
    expect(
      normalizeOfficeSettings({ schedule: { '0': { working: true, start: '10:00', end: '12:00' } } }).schedule[0]
        .working,
    ).toBe(false);
    const bad = { ...CONFIG, schedule: CONFIG.schedule.map((d, i) => (i === 2 ? { ...d, end: '09:00' } : d)) };
    expect(validateOfficeConfig(bad)).toContain('Tuesday: end must be after start.');
    expect(validateOfficeConfig(CONFIG)).toEqual([]);
  });
});

describe('late rule (start + grace, minute resolution)', () => {
  it('10:15:59 is on time, 10:16:00 is late by 16 minutes (counted from the start)', () => {
    expect(lateInfo(at('2026-12-10T04:45:59Z'), MON)).toEqual({ isLate: false, lateMinutes: 0 });
    expect(lateInfo(at('2026-12-10T04:46:00Z'), MON)).toEqual({ isLate: true, lateMinutes: 16 });
  });
  it('a Saturday clock-in at 10:20 is late', () =>
    expect(lateInfo(istInstant('2026-12-12', '10:20'), SAT)).toEqual({ isLate: true, lateMinutes: 20 }));
  it('grace is a setting', () =>
    expect(lateInfo(istInstant('2026-12-10', '10:20'), { ...MON, graceMinutes: 30 }).isLate).toBe(false));
});

describe('hours (break rule)', () => {
  it('a 9 h span gives 8 h net', () =>
    expect(workedTime(istInstant('2026-12-10', '10:00'), istInstant('2026-12-10', '19:00'), MON, CONFIG)).toMatchObject({
      spanMinutes: 540,
      breakMinutes: 60,
      netMinutes: 480,
    }));
  it('a 3 h span has no break deduction', () =>
    expect(
      workedTime(istInstant('2026-12-10', '10:00'), istInstant('2026-12-10', '13:00'), MON, CONFIG).netMinutes,
    ).toBe(180));
  it('never negative', () =>
    expect(
      workedTime(istInstant('2026-12-10', '13:00'), istInstant('2026-12-10', '10:00'), MON, CONFIG).netMinutes,
    ).toBe(0));
});

describe('day type and status', () => {
  const rec = (date: string, inT: string, outT?: string) => ({
    clockInAt: istInstant(date, inT),
    clockOutAt: outT ? istInstant(date, outT) : null,
  });
  const ev = (dateKey: string, record: ReturnType<typeof rec> | null, extra: object = {}) =>
    evaluateDay({ dateKey, today: '2026-12-16', record, ...extra }, CONFIG, HOLIDAYS);

  it('Sunday and configured holidays are holidays', () => {
    expect(dayType('2026-12-13', CONFIG, NO_HOLIDAYS)).toMatchObject({ kind: 'holiday', reason: 'weekly' });
    expect(dayType('2026-12-25', CONFIG, HOLIDAYS)).toMatchObject({ kind: 'holiday', name: 'Christmas' });
  });
  it('Sunday/holiday: never late, never absent', () => {
    expect(ev('2026-12-13', null).status).toBe('Holiday');
    expect(ev('2026-12-25', null).status).toBe('Holiday');
    const worked = ev('2026-12-13', rec('2026-12-13', '11:30', '15:00'));
    expect(worked).toMatchObject({ status: 'Present', isLate: false });
  });
  it('priority: On Leave over attendance; Incomplete / In Progress; Half Day; Late; Present; Absent', () => {
    expect(ev('2026-12-14', rec('2026-12-14', '10:30', '19:00'), { leavePortion: 1 }).status).toBe('On Leave');
    expect(ev('2026-12-14', rec('2026-12-14', '10:00')).status).toBe('Incomplete');
    expect(ev('2026-12-16', rec('2026-12-16', '10:00')).status).toBe('In Progress');
    // Pre-0012 while cutover NULL: 10:30-13:00 (2.5h < 4h) is Half Day
    expect(ev('2026-12-14', rec('2026-12-14', '10:30', '13:00')).status).toBe('Half Day');
    // On/after cutover: 10:30-13:00 (2.5h < 3.5h) is Needs review; 10:00-15:00 is Half Day
    const shiftCfg = { ...CONFIG, autoHalfDayCutoverDate: '2026-12-01' };
    expect(evaluateDay({ dateKey: '2026-12-14', today: '2026-12-16', record: rec('2026-12-14', '10:30', '13:00') }, shiftCfg, HOLIDAYS).status).toBe('Needs review');
    expect(evaluateDay({ dateKey: '2026-12-14', today: '2026-12-16', record: rec('2026-12-14', '10:00', '15:00') }, shiftCfg, HOLIDAYS).status).toBe('Half Day');
    expect(ev('2026-12-14', rec('2026-12-14', '10:30', '19:00'))).toMatchObject({ status: 'Late', lateMinutes: 30 });
    expect(ev('2026-12-14', rec('2026-12-14', '10:05', '19:00'))).toMatchObject({
      status: 'Present',
      workingMinutes: 475,
    });
    expect(ev('2026-12-14', null).status).toBe('Absent');
    expect(ev('2026-12-17', null).status).toBeNull();
  });
  it('Half Day threshold is configurable; half-day leave suppresses lateness; before joining is not Absent', () => {
    const laxThresholds = {
      ...CONFIG,
      autoHalfDayCutoverDate: '2026-12-01',
      earlyLeaveGraceMinutes: 480,
      weekdayHalfDayMinHours: 0,
      weekdayFullDayMinHours: 0,
    };
    expect(
      evaluateDay(
        { dateKey: '2026-12-14', today: '2026-12-16', record: rec('2026-12-14', '10:00', '12:00') },
        laxThresholds,
        HOLIDAYS,
      ).status,
    ).toBe('Present');
    expect(ev('2026-12-14', rec('2026-12-14', '14:00', '19:00'), { leavePortion: 0.5 }).isLate).toBe(false);
    expect(ev('2026-12-14', null, { joiningDate: '2026-12-15' }).status).toBeNull();
  });
  it('summarizes a month', () => {
    const s = summarizeDays([
      ev('2026-12-14', rec('2026-12-14', '10:30', '19:00')),
      ev('2026-12-15', rec('2026-12-15', '10:00', '19:00')),
      ev('2026-12-11', null),
      ev('2026-12-13', null),
    ]);
    expect(s).toMatchObject({ present: 2, late: 1, absent: 1, holidays: 1 });
  });
  it('attendanceView ignores legacy client-written values', () => {
    const legacy = {
      employeeUid: 'u',
      attendanceDate: '2026-12-14',
      status: 'Present',
      isLate: false,
      lateMinutes: 0,
      workingMinutes: 0,
      clockInAt: { toDate: () => istInstant('2026-12-14', '10:40') },
    } as unknown as Attendance;
    expect(attendanceView(legacy, CONFIG, HOLIDAYS, '2026-12-16')).toMatchObject({
      status: 'Incomplete',
      isLate: true,
      lateMinutes: 40,
    });
  });
});

describe('leave days', () => {
  const plan = (type: 'Full Day' | 'Half Day' | 'Multiple Days', s: string, e?: string, excludeHolidays = true) =>
    planLeave({ type, startDate: s, endDate: e, excludeHolidays }, CONFIG, HOLIDAYS);
  it('a range across a Sunday and a holiday counts working days only', () => {
    const p = plan('Multiple Days', '2026-12-24', '2026-12-28'); // Thu 24, [Fri 25 holiday], Sat 26, [Sun 27], Mon 28
    expect(p.days.map((d) => d.date)).toEqual(['2026-12-24', '2026-12-26', '2026-12-28']);
    expect(p.duration).toBe(3);
  });
  it('holidays count when the policy flag is off (Sundays never do)', () =>
    expect(plan('Multiple Days', '2026-12-24', '2026-12-28', false).duration).toBe(4));
  it('trims a range to its first and last working day', () =>
    expect(plan('Multiple Days', '2026-12-27', '2026-12-29')).toMatchObject({
      startDate: '2026-12-28',
      endDate: '2026-12-29',
      duration: 2,
    }));
  it('half day = 0.5 on one date; full day = 1', () => {
    expect(plan('Half Day', '2026-12-14', '2026-12-20')).toMatchObject({
      startDate: '2026-12-14',
      endDate: '2026-12-14',
      duration: 0.5,
    });
    expect(plan('Full Day', '2026-12-14').duration).toBe(1);
  });
  it('rejects end before start, zero-day requests and spans over 31 days', () => {
    expect(() => plan('Multiple Days', '2026-12-15', '2026-12-14')).toThrow(/on or after/);
    expect(() => plan('Full Day', '2026-12-13')).toThrow(/Sunday or a holiday/);
    expect(() => plan('Multiple Days', '2026-12-01', '2027-01-15')).toThrow(/at most 31/);
  });
  it('detects overlap with existing markers', () =>
    expect(findLeaveConflicts(plan('Multiple Days', '2026-12-14', '2026-12-16'), new Set(['2026-12-15']))).toEqual([
      '2026-12-15',
    ]));
  it('closed months and reasons', () => {
    expect(() => assertOpenMonth('2026-11-30', '2026-11')).toThrow(/closed/);
    expect(() => assertOpenMonth('2026-12-01', '2026-11')).not.toThrow();
    expect(validateLeaveReason('', false)).toBeNull();
    expect(validateLeaveReason('sick', true)).toMatch(/at least 10/);
  });
});

describe('policies and versions', () => {
  const trainee = normalizeVersion('v1', {
    monthlyLeaveCredit: 1,
    allowedLateCount: 2,
    lateDeduction: 0.5,
    effectiveFrom: '2026-01-01',
  });
  const permanent = normalizeVersion('v1', {
    monthlyLeaveCredit: 2,
    allowedLateCount: 4,
    lateDeduction: 0.5,
    effectiveFrom: '2026-01-01',
  });
  it('trainee with 3 lates → 0.5; permanent with 5 lates → 0.5; within free lates → 0', () => {
    expect(lateDeduction(3, trainee)).toBe(0.5);
    expect(lateDeduction(5, permanent)).toBe(0.5);
    expect(lateDeduction(4, permanent)).toBe(0);
  });
  it('a legacy header without versions is v1; carry-forward defaults to unlimited', () => {
    const p = normalizePolicy(
      'trainee-default',
      {
        name: 'T',
        employmentType: 'Trainee',
        monthlyLeaveCredit: 1,
        allowedLateCount: 2,
        lateDeduction: 0.5,
        carryForwardEnabled: true,
        effectiveFrom: '2026-12-01',
      },
      [],
    );
    expect(p.versions).toHaveLength(1);
    expect(p.versions[0]).toMatchObject({ id: 'v1', maximumCarryForward: null, excludeHolidaysFromLeave: true });
    expect(nextVersionId(p)).toBe('v2');
  });
  it('a new version applies only from its effective date; earlier (closed) months keep the old one', () => {
    const p = normalizePolicy('p', {}, [
      { id: 'v1', data: { monthlyLeaveCredit: 1, allowedLateCount: 2, effectiveFrom: '2026-01-01' } },
      { id: 'v2', data: { monthlyLeaveCredit: 2, allowedLateCount: 2, effectiveFrom: '2027-01-01' } },
    ]);
    expect(versionInForce(p, '2026-12').id).toBe('v1');
    expect(versionInForce(p, '2027-01').id).toBe('v2');
    expect(versionInForce(p, '2025-06').id).toBe('v1');
  });
  it('assignment in force (trainee → permanent mid-month applies to that month)', () => {
    const a = [
      { policyId: 'trainee', effectiveFrom: '2026-06-10' },
      { policyId: 'permanent', effectiveFrom: '2026-12-15' },
    ];
    expect(assignmentInForce(a, '2026-06')?.policyId).toBe('trainee');
    expect(assignmentInForce(a, '2026-11')?.policyId).toBe('trainee');
    expect(assignmentInForce(a, '2026-12')?.policyId).toBe('permanent');
    expect(assignmentInForce(a, '2026-05')).toBeNull();
  });
  it('effective dates: first of next month by default; never inside a closed month', () => {
    expect(defaultEffectiveFrom('2026-12-10')).toBe('2027-01-01');
    expect(validateEffectiveFrom('2026-11-01', '2026-11', '2026-12-10')).toMatch(/earliest/);
    expect(validateEffectiveFrom('2026-12-15', '', '2026-12-10')).toMatch(/first day/);
    expect(validateEffectiveFrom('2026-12-01', '2026-11', '2026-12-10')).toBeNull();
  });
  it('validates inputs and lists changes for the confirmation dialog', () => {
    expect(validateVersionInput({ ...trainee, monthlyLeaveCredit: 1.3 })).toHaveLength(1);
    expect(diffVersions(trainee, { ...trainee, allowedLateCount: 3, maximumCarryForward: 10 })).toEqual([
      { label: 'Free lates per month', before: '2', after: '3' },
      { label: 'Carry-forward', before: 'Unlimited', after: 'Up to 10 day(s)' },
    ]);
  });
});

describe('ledger and month close', () => {
  const v = normalizeVersion('v1', { monthlyLeaveCredit: 1, allowedLateCount: 2, lateDeduction: 0.5 });
  const summary = {
    present: 20,
    late: 3,
    absent: 0,
    halfDay: 0,
    onLeave: 1,
    holidays: 4,
    lateMinutes: 50,
    workingMinutes: 9000,
  };
  const base = {
    employeeUid: 'u1',
    joiningDate: '2026-10-05',
    policyId: 'trainee',
    version: v,
    prorateFirstMonth: false,
    summary,
  };

  it('accrual: full in the joining month by default, prorated when enabled, none before joining', () => {
    expect(monthlyAccrual('2026-10', '2026-10-05', v, false)).toBe(1);
    expect(monthlyAccrual('2026-10', '2026-10-20', { monthlyLeaveCredit: 2 }, true)).toBe(0.5);
    expect(monthlyAccrual('2026-09', '2026-10-05', v, false)).toBe(0);
  });
  it('open months run from the month after the last closed one (or joining) to now', () => {
    expect(openMonths('', '2026-10-05', '2026-12')).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(openMonths('2026-11', '2026-10-05', '2026-12')).toEqual(['2026-12']);
    expect(nextClosableMonth('2026-11', '2026-12', '2026-10')).toBeNull();
    expect(nextClosableMonth('', '2026-12', '2026-10')).toBe('2026-10');
  });
  it('plans accrual and late deduction; running it twice writes nothing new', () => {
    const first = planMonthClose({
      ...base,
      month: '2026-11',
      entries: [{ id: 'r1_used', employeeUid: 'u1', month: '2026-11', type: 'leave_used', amount: -1 }],
    });
    expect(first.entries.map((e) => [e.id, e.amount])).toEqual([
      [ledgerIds.accrual('u1', '2026-11'), 1],
      [ledgerIds.late('u1', '2026-11'), -0.5],
    ]);
    expect(first).toMatchObject({ openingBalance: 0, leaveUsed: 1, closingBalance: -0.5 });
    const written = first.entries.map((e) => ({
      id: e.id,
      employeeUid: 'u1',
      month: '2026-11',
      type: e.type,
      amount: e.amount,
    }));
    const again = planMonthClose({
      ...base,
      month: '2026-11',
      entries: [{ id: 'r1_used', employeeUid: 'u1', month: '2026-11', type: 'leave_used', amount: -1 }, ...written],
    });
    expect(again.entries).toEqual([]);
    expect(again.closingBalance).toBe(first.closingBalance);
  });
  it('a carry-forward cap writes an adjustment with a reason', () => {
    const capped = planMonthClose({
      ...base,
      month: '2026-11',
      version: { ...v, maximumCarryForward: 2 },
      summary: { ...summary, late: 0 },
      entries: [{ id: 'x', employeeUid: 'u1', month: '2026-10', type: 'accrual', amount: 3 }],
    });
    const carry = capped.entries.find((e) => e.type === 'adjustment');
    expect(carry).toMatchObject({ amount: -2 });
    expect(carry?.reason).toMatch(/cap/);
    expect(capped.closingBalance).toBe(2);
  });
  it('the balance built from transactions equals the live computed balance after a close', () => {
    const entries: (LedgerEntry & { id: string })[] = [
      { id: 'r1_used', employeeUid: 'u1', month: '2026-11', type: 'leave_used', amount: -1 },
    ];
    const open = [
      { month: '2026-11', accrual: 1, lateDeduction: lateDeduction(3, v) },
      { month: '2026-12', accrual: 1, lateDeduction: 0 },
    ];
    const before = liveBalance(entries, open);
    const plan = planMonthClose({ ...base, month: '2026-11', entries });
    const after = liveBalance(
      [
        ...entries,
        ...plan.entries.map((e) => ({ id: e.id, employeeUid: 'u1', month: '2026-11', type: e.type, amount: e.amount })),
      ],
      open.slice(1),
    );
    expect(after.balance).toBe(before.balance);
    expect(before).toMatchObject({ balance: 0.5, used: 1, projectedLateDeduction: 0.5 });
  });
});

describe('normalisation and permissions', () => {
  it('legacy assignedPolicyId becomes an assignment from the joining date', () =>
    expect(
      normalizeProfile({ uid: 'u', assignedPolicyId: 'trainee', joiningDate: '2026-03-01', accountStatus: 'active' })
        .leavePolicyAssignments,
    ).toEqual([{ policyId: 'trainee', effectiveFrom: '2026-03-01' }]));
  it('holiday map skips retired holidays and keeps legacy ones', () =>
    expect([
      ...holidayMap([
        { date: '2026-12-25', name: 'X' },
        { date: '2026-12-26', name: 'Y', active: false },
      ]).keys(),
    ]).toEqual(['2026-12-25']));
  it('capabilities come from claims only', () => {
    const superAdmin = claimsFromToken({ admin: true, role: 'super_admin' });
    const admin = claimsFromToken({ admin: true, role: 'admin' });
    const policyAdmin = claimsFromToken({ admin: true, role: 'admin', perms: ['policies'] });
    const employee = claimsFromToken({ role: 'super_admin' }); // no admin claim → nothing
    expect(can(superAdmin, 'viewAuditLogs')).toBe(true);
    expect(can(admin, 'viewAuditLogs')).toBe(false);
    expect(can(admin, 'editPolicies')).toBe(false);
    expect(can(policyAdmin, 'editPolicies')).toBe(true);
    expect(can(admin, 'closeMonth')).toBe(true);
    expect(Object.values(capabilities(employee)).some(Boolean)).toBe(false);
  });
});

describe('month evaluation and policy resolution', () => {
  it('evaluates every day of a month (absent, holiday, leave, late)', async () => {
    const { evaluateMonth } = await import('@/lib/attendanceRules');
    const days = evaluateMonth(
      {
        month: '2026-12',
        today: '2027-01-05',
        records: new Map([
          [
            '2026-12-01',
            { clockInAt: istInstant('2026-12-01', '10:20'), clockOutAt: istInstant('2026-12-01', '19:00') },
          ],
        ]),
        leave: new Map([['2026-12-02', 1]]),
        joiningDate: '2026-12-01',
      },
      CONFIG,
      HOLIDAYS,
    );
    expect(days).toHaveLength(31);
    const s = summarizeDays(days);
    // 31 days − 4 Sundays − Christmas = 26 working days: 1 present (late), 1 leave, 24 absent.
    expect(s).toMatchObject({ present: 1, late: 1, onLeave: 1, absent: 24, holidays: 5 });
  });
  it('resolves the assigned policy, or falls back to the active policy for the employment type', async () => {
    const { resolvePolicy } = await import('@/lib/policies');
    const t = normalizePolicy('trainee-default', { employmentType: 'Trainee', monthlyLeaveCredit: 1 }, []);
    const p = normalizePolicy('permanent-default', { employmentType: 'Permanent', monthlyLeaveCredit: 2 }, []);
    expect(resolvePolicy([], 'Trainee', [t, p], '2026-12')?.policy.id).toBe('trainee-default');
    expect(
      resolvePolicy([{ policyId: 'permanent-default', effectiveFrom: '2026-12-15' }], 'Trainee', [t, p], '2026-12')
        ?.version.monthlyLeaveCredit,
    ).toBe(2);
    expect(resolvePolicy([], 'Intern', [t, p], '2026-12')).toBeNull();
  });
});

describe('leave dates (Phase 3 leave calendar)', () => {
  it('v2 records use their exact dates, clipped to the record range', () => {
    expect(
      leaveDatesOf({
        startDate: '2027-01-04',
        endDate: '2027-01-08',
        leaveType: 'Multiple Days',
        dates: ['2027-01-04', '2027-01-08', '2027-01-20', 'junk'],
      }),
    ).toEqual(['2027-01-04', '2027-01-08']);
  });
  it('legacy records expand from the range without Sundays', () => {
    expect(leaveDatesOf({ startDate: '2026-12-12', endDate: '2026-12-14', leaveType: 'Multiple Days' })).toEqual([
      '2026-12-12',
      '2026-12-14',
    ]);
    expect(leaveDatesOf({ startDate: '2026-12-12', endDate: '2026-12-14', leaveType: 'Full Day' })).toEqual([
      '2026-12-12',
    ]);
  });
  it('leaveDaysByDate counts only listed dates, so a gap in the list is not leave', () => {
    const map = leaveDaysByDate([
      {
        startDate: '2027-01-04',
        endDate: '2027-01-08',
        leaveType: 'Multiple Days',
        duration: 2,
        dates: ['2027-01-04', '2027-01-08'],
      },
    ]);
    expect([...map.keys()]).toEqual(['2027-01-04', '2027-01-08']);
  });
  it('a full month is 26 leave days; over 31 calendar days gives the limit message', () => {
    const req = { type: 'Multiple Days' as const, excludeHolidays: true };
    expect(
      planLeave({ ...req, startDate: '2027-01-01', endDate: '2027-01-30' }, DEFAULT_OFFICE_CONFIG, new Map()).duration,
    ).toBe(26);
    expect(() =>
      planLeave({ ...req, startDate: '2027-01-01', endDate: '2027-02-01' }, DEFAULT_OFFICE_CONFIG, new Map()),
    ).toThrow(LEAVE_LIMIT_MESSAGE);
    expect(MAX_LEAVE_DAYS).toBe(27);
  });
});
