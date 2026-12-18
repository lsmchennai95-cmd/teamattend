import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeBalance } from '@/lib/balance';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { normalizePolicy } from '@/lib/policies';
import {
  buildTraineeCreditsPageModel,
  computeTraineeLeaveCredit,
  formatDaysLeftLabel,
  formatLeavePageHeroDisplay,
  formatTraineeLeaveDisplay,
  tenure,
  traineeNextCreditDate,
  traineeYearCreditMonths,
} from '@/lib/traineeLeave';
import { istInstant } from '@/lib/time';
import { buildMobileAttendanceMonthMap } from '@/features/attendance/utils/mobileCalendarMap';
import type { WithId } from '@/services/supabase/realtime';
import type { Attendance, Holiday, LeaveRecord } from '@/types';

const traineePolicy = normalizePolicy(
  'trainee-default',
  { name: 'Trainee Default Policy', employmentType: 'Trainee', status: 'active' },
  [{ id: 'v1', data: { monthlyLeaveCredit: 1, allowedLateCount: 2, lateDeduction: 0.5, effectiveFrom: '2026-10-01' } }],
);

const permanentPolicy = normalizePolicy(
  'permanent-default',
  { name: 'Permanent', employmentType: 'Permanent', status: 'active' },
  [{ id: 'v1', data: { monthlyLeaveCredit: 2, allowedLateCount: 4, lateDeduction: 0.5, effectiveFrom: '2026-01-01' } }],
);

describe('tenure() calculation (M09E / M09F)', () => {
  it('computes 21 Oct 2026 to 18 Dec 2026 as 1 month 27 days (58 days total)', () => {
    const res = tenure('2026-10-21', '2026-12-18');
    expect(res.kind).toBe('active');
    expect(res.months).toBe(1);
    expect(res.days).toBe(27);
    expect(res.totalDays).toBe(58);
    expect(res.anchorDate).toBe('2026-11-21');
    expect(res.nextAnniversaryDate).toBe('2026-12-21');
    expect(res.daysLeftToNextMonth).toBe(3);
    expect(res.formatted).toBe('1 month 27 days');
  });

  it('handles same day, plural months, future dates, and missing dates', () => {
    expect(tenure('2026-10-21', '2026-10-21')).toMatchObject({
      kind: 'active',
      months: 0,
      days: 0,
      totalDays: 0,
      formatted: '0 days',
    });

    expect(tenure('2026-10-21', '2026-12-21').formatted).toBe('2 months');
    expect(tenure('2026-11-21', '2026-12-21').formatted).toBe('1 month');
    expect(tenure('2027-01-01', '2026-12-18')).toMatchObject({
      kind: 'future',
      formatted: 'Starts on 1 Jan 2027',
    });
    expect(tenure('', '2026-12-18')).toMatchObject({
      kind: 'missing',
      formatted: '—',
    });
  });

  it('applies documented clamp for join 31 Jan -> today 28 Feb (0m 28d) and leap-year 29 Feb 2028', () => {
    // 28 < 31 -> completed calendar months before leftover days = 0, anchor = 31 Jan, days = 28
    expect(tenure('2026-01-31', '2026-02-28')).toMatchObject({
      months: 0,
      days: 28,
      totalDays: 28,
      anchorDate: '2026-01-31',
      formatted: '28 days',
    });

    // Leap year join 2028-02-29
    expect(tenure('2028-02-29', '2028-03-29')).toMatchObject({
      months: 1,
      days: 0,
      totalDays: 29,
      formatted: '1 month',
    });
    expect(tenure('2028-02-29', '2029-02-28')).toMatchObject({
      months: 11,
      days: 30,
      totalDays: 365,
      formatted: '11 months 30 days',
    });
    expect(tenure('2028-02-29', '2029-03-01')).toMatchObject({
      months: 12,
      days: 1,
      totalDays: 366,
      anchorDate: '2029-02-28',
      formatted: '12 months 1 day',
    });
  });
});

describe('Trainee calendar-month 1st leave credit rules (Part A & Part B)', () => {
  it('gives 0 in joining month, +1 on 1st of each later calendar month, and resets cleanly on 1 Jan', () => {
    expect(traineeYearCreditMonths('2026-10-21', '2026-10-31')).toBe(0);
    expect(traineeNextCreditDate('2026-10-21', '2026-10-31')).toBe('2026-11-01');

    expect(traineeYearCreditMonths('2026-10-21', '2026-11-01')).toBe(1);
    expect(traineeNextCreditDate('2026-10-21', '2026-11-01')).toBe('2026-12-01');

    expect(traineeYearCreditMonths('2026-10-21', '2026-12-01')).toBe(2);
    expect(traineeNextCreditDate('2026-10-21', '2026-12-01')).toBe('2027-01-01');

    // Fresh balance on 1 Jan 2027: 2026 used leaves do not carry into 2027
    const jan2027 = computeTraineeLeaveCredit({
      joinedDate: '2026-10-21',
      today: '2027-01-01',
      monthlyCredit: 1,
      leaveRequests: [
        { id: 'r2026', status: 'approved', duration: 1, startDate: '2026-12-17', leaveTypeName: 'Casual Leave' },
      ],
    });
    expect(jan2027.earned).toBe(1);
    expect(jan2027.used).toBe(0);
    expect(jan2027.available).toBe(1);
    expect(jan2027.nextCreditDate).toBe('2027-02-01');
  });

  it('computes Madhan example (joined 21 Oct 2026, today 18 Dec 2026, Casual 17 Dec) as earned 2, used 1, available 1, next credit 1 Jan', () => {
    const res = computeTraineeLeaveCredit({
      joinedDate: '2026-10-21',
      today: '2026-12-18',
      monthlyCredit: 1,
      leaveRequests: [{ id: 'r1', status: 'approved', duration: 1, startDate: '2026-12-17', leaveTypeName: 'Casual Leave' }],
    });
    expect(res.earned).toBe(2);
    expect(res.used).toBe(1);
    expect(res.available).toBe(1);
    expect(res.nextCreditDate).toBe('2027-01-01');
    expect(res.daysUntilNextCredit).toBe(14);
    expect(res.latestTimeline).toHaveLength(3);
    expect(res.latestTimeline.map((s) => s.date)).toEqual(['2026-11-01', '2026-12-01', '2027-01-01']);

    const creditsPage = buildTraineeCreditsPageModel({
      credit: res,
      leaveRequests: [{ id: 'r1', status: 'approved', duration: 1, startDate: '2026-12-17', leaveTypeName: 'Casual Leave' }],
      today: '2026-12-18',
    });
    expect(creditsPage.availableYears).toEqual([2026, 2027]);
    expect(creditsPage.summary).toEqual({ earned: 2, used: 1, left: 1 });
    expect(creditsPage.byYear[2026].history.map((h) => h.amountText)).toEqual(['0', '+1', '+1', '-1']);
    expect(creditsPage.byYear[2026].history[3].title).toContain('17 Dec 2026, Casual Leave, 1 day used');
    expect(creditsPage.byYear[2027].comingUp.length).toBeGreaterThanOrEqual(1);
  });

  it('caps negative balances at 0 when used > earned, counts half days & pending, and leaves non-trainee unchanged', () => {
    const overused = computeTraineeLeaveCredit({
      joinedDate: '2026-10-21',
      today: '2026-12-18',
      monthlyCredit: 1,
      leaveRequests: [
        { status: 'approved', duration: 2, startDate: '2026-12-14' },
        { status: 'pending', duration: 0.5, startDate: '2026-12-16' },
      ],
    });
    expect(overused.earned).toBe(2);
    expect(overused.used).toBe(2.5);
    expect(overused.rawAvailable).toBe(-0.5);
    expect(overused.available).toBe(0);

    const permBal = computeBalance({
      joiningDate: '2026-11-21',
      employmentType: 'Permanent',
      assignments: [],
      entries: [],
      policies: [permanentPolicy],
      attendance: new Map(),
      leave: new Map(),
      config: DEFAULT_OFFICE_CONFIG,
      holidays: new Map(),
      today: '2026-12-18',
    });
    expect(permBal.traineeCredit).toBeNull();
    // Permanent still accrues 2d for Nov + 2d for Dec = 4
    expect(permBal.balance).toBe(4);

    const traineeBal = computeBalance({
      joiningDate: '2026-10-21',
      employmentType: 'Trainee',
      assignments: [],
      entries: [{ employeeUid: 'u1', month: '2026-12', type: 'leave_used', amount: -1 }],
      policies: [traineePolicy],
      attendance: new Map(),
      leave: new Map([['2026-12-17', 1]]),
      leaveRequests: [{ status: 'approved', duration: 1, startDate: '2026-12-17' }],
      config: DEFAULT_OFFICE_CONFIG,
      holidays: new Map(),
      today: '2026-12-18',
    });
    expect(traineeBal.traineeCredit).not.toBeNull();
    expect(traineeBal.balance).toBe(1);
    expect(traineeBal.used).toBe(1);
  });

  it('formats Home Leave Balance metric and Leave card chips with correct plurals (M04M)', () => {
    expect(formatTraineeLeaveDisplay({ used: 1, earned: 2, available: 1 }, 2026)).toMatchObject({
      homeMetricText: '1 /2 used',
      leaveCardLabel: 'Leave used · 2026',
      leaveCardValue: '1 / 2 days',
      chipLabel: '1 day left',
      chipTone: 'green',
    });

    expect(formatTraineeLeaveDisplay({ used: 2, earned: 2, available: 0 }, 2026)).toMatchObject({
      homeMetricText: '2 /2 used',
      chipLabel: 'No leave left',
      chipTone: 'amber',
    });

    expect(formatTraineeLeaveDisplay({ used: 0.5, earned: 2, available: 1.5 }, 2026)).toMatchObject({
      homeMetricText: '0.5 /2 used',
      chipLabel: '1.5 days left',
      chipTone: 'green',
    });

    expect(formatTraineeLeaveDisplay({ used: 1.5, earned: 2, available: 0.5 }, 2026)).toMatchObject({
      homeMetricText: '1.5 /2 used',
      chipLabel: '0.5 day left',
      chipTone: 'green',
    });
  });

  it('formats Leave page hero labels, plural days left, amber/zero states, "No leave yet", and ring progress (M05R)', () => {
    expect(formatDaysLeftLabel(1)).toBe('1 day left');
    expect(formatDaysLeftLabel(0.5)).toBe('0.5 day left');
    expect(formatDaysLeftLabel(0)).toBe('0 days left');
    expect(formatDaysLeftLabel(2)).toBe('2 days left');

    // Trainee with 1 of 2 used -> 50% ring progress, "1/2", "1 day left"
    const oneUsed = formatLeavePageHeroDisplay({
      used: 1,
      earned: 2,
      available: 1,
      year: 2026,
      monthlyCredit: 1,
      nextCreditDateShort: '1 Jan',
    });
    expect(oneUsed.ringRatioText).toBe('1/2');
    expect(oneUsed.progress).toBe(0.5);
    expect(oneUsed.yearLabel).toBe('Leave · 2026');
    expect(oneUsed.headline).toBe('1 day left');
    expect(oneUsed.subline).toBe('Used 1 of 2 earned days');
    expect(oneUsed.amberChip).toBeNull();

    // 0 left -> "No leave left" + amber chip "Next +1 on 1 Jan"
    const zeroLeft = formatLeavePageHeroDisplay({
      used: 2,
      earned: 2,
      available: 0,
      year: 2026,
      monthlyCredit: 1,
      nextCreditDateShort: '1 Jan',
    });
    expect(zeroLeft.ringRatioText).toBe('2/2');
    expect(zeroLeft.progress).toBe(1);
    expect(zeroLeft.headline).toBe('No leave left');
    expect(zeroLeft.amberChip).toBe('Next +1 on 1 Jan');

    // 0 earned (before first credit) -> ring 0, "No leave yet", "First credit on 1 Nov"
    const zeroEarned = formatLeavePageHeroDisplay({
      used: 0,
      earned: 0,
      available: 0,
      year: 2026,
      monthlyCredit: 1,
      nextCreditDateShort: '1 Nov',
    });
    expect(zeroEarned.ringRatioText).toBe('0/0');
    expect(zeroEarned.progress).toBe(0);
    expect(zeroEarned.headline).toBe('No leave yet');
    expect(zeroEarned.amberChip).toBe('First credit on 1 Nov');
  });
});

describe('Calendar half-day and priority rendering states (M06F)', () => {
  const emptyHolidays: WithId<Holiday>[] = [];
  const holidaysMap = new Map<string, string>();

  const makeLeave = (
    id: string,
    date: string,
    leaveType: 'Half Day' | 'Full Day',
    status: 'approved' | 'pending',
    session?: 'am' | 'pm',
  ): WithId<LeaveRecord> => ({
    id,
    employeeUid: 'emp-1',
    startDate: date,
    endDate: date,
    leaveType,
    leaveTypeName: 'Casual Leave',
    duration: leaveType === 'Half Day' ? 0.5 : 1,
    reason: 'Test',
    status,
    session,
    dates: [date],
  });

  const makeAtt = (id: string, date: string, timeHHmm: string, isLate: boolean): WithId<Attendance> => ({
    id,
    employeeUid: 'emp-1',
    attendanceDate: date,
    clockInAt: istInstant(date, timeHHmm),
    clockOutAt: istInstant(date, '19:00'),
    status: isLate ? 'Late' : 'Present',
    isLate,
    lateMinutes: isLate ? 25 : 0,
    workingMinutes: 480,
  });

  it('produces distinct states for approved half-day, late only, late + half-day, and pending half-day', () => {
    const model = buildMobileAttendanceMonthMap({
      month: '2026-12',
      today: '2026-12-18',
      joiningDate: '2026-10-21',
      attendanceRows: [
        makeAtt('a1', '2026-12-08', '09:55', false), // on-time + approved half day -> half only
        makeAtt('a2', '2026-12-09', '10:25', true), // late only
        makeAtt('a3', '2026-12-10', '10:25', true), // late + approved half day
      ],
      leaveRows: [
        makeLeave('l1', '2026-12-08', 'Half Day', 'approved', 'pm'),
        makeLeave('l2', '2026-12-10', 'Half Day', 'approved', 'am'),
        makeLeave('l3', '2026-12-11', 'Half Day', 'pending', 'am'),
      ],
      holidayRows: emptyHolidays,
      holidaysMap,
      config: DEFAULT_OFFICE_CONFIG,
    });

    const halfOnly = model.byDate.get('2026-12-08');
    expect(halfOnly?.halfDayVisual).toBe('approved_half');
    expect(halfOnly?.summaryLabel).toBe('Half day leave');
    expect(halfOnly?.leaveSessionLabel).toBe('Afternoon (PM)');

    const lateOnly = model.byDate.get('2026-12-09');
    expect(lateOnly?.halfDayVisual).toBeUndefined();
    expect(lateOnly?.dotKind).toBe('late');
    expect(lateOnly?.isLate).toBe(true);

    const lateAndHalf = model.byDate.get('2026-12-10');
    expect(lateAndHalf?.halfDayVisual).toBe('late_and_half');
    expect(lateAndHalf?.isLate).toBe(true);
    expect(lateAndHalf?.lateMinutes).toBe(25);
    expect(lateAndHalf?.summaryLabel).toBe('Late + Half day');
    expect(lateAndHalf?.leaveSessionLabel).toBe('Morning (AM)');

    const pendingHalf = model.byDate.get('2026-12-11');
    expect(pendingHalf?.halfDayVisual).toBe('pending_half');
    expect(pendingHalf?.dotKind).toBe('pending_leave');
    expect(pendingHalf?.summaryLabel).toBe('Pending half-day leave');
  });
});

describe('Trainee leave SQL migration security & idempotency invariants', () => {
  const sql = readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/202612180002_trainee_calendar_month_credit.sql'),
    'utf8',
  );

  it('defines idempotent SECURITY DEFINER RPCs with Asia/Kolkata, strict grants, calendar-year reset, and balance guard', () => {
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.trainee_year_credit_months');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.trainee_next_credit_date');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.get_employee_leave_balance');
    expect(sql).toContain('SECURITY DEFINER');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.get_employee_leave_balance(UUID) FROM PUBLIC, anon');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.get_employee_leave_balance(UUID) TO authenticated');
    expect(sql).toContain('Employees can only read their own leave balance.');
    expect(sql).toContain('Asia/Kolkata');
    expect(sql).toContain('Insufficient leave balance:');
  });
});
