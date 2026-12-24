import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildMobileAttendanceDaysList,
  buildMobileAttendanceMonthMap,
  computeMonthlyAttendanceSummary,
  computeWeeklyAttendanceOverview,
  COUNT_UNEXCUSED_ABSENCE_AS_LOP,
  getCalendarCellPresentation,
} from '@/features/attendance/utils/mobileCalendarMap';
import {
  allocateLeaveYearWithLop,
  computeTraineeLeaveCredit,
  formatAttendanceSummaryCards,
  sumLopDaysForMonth,
} from '@/lib/traineeLeave';
import { holidayMap } from '@/lib/normalize';
import { DEFAULT_OFFICE_CONFIG, type OfficeConfig } from '@/lib/officeSettings';
import { istInstant } from '@/lib/time';
import type { WithId } from '@/services/supabase/realtime';
import type { Attendance, Holiday, LeaveRecord } from '@/types';

function makeWorkedDay(dateKey: string, inTime = '10:00', outTime = '19:00', isLate = false): WithId<Attendance> {
  return {
    id: `att-${dateKey}`,
    employeeUid: 'emp-1',
    attendanceDate: dateKey,
    clockInAt: istInstant(dateKey, inTime).toISOString(),
    clockOutAt: istInstant(dateKey, outTime).toISOString(),
    status: isLate ? 'Late' : 'Present',
    isLate,
    lateMinutes: isLate ? 30 : 0,
    workingMinutes: 480,
  };
}

describe('Mobile Attendance Month stat cards & unified IST counting rules', () => {
  it('computes Dec 2026 accurately: 26 working days, 14 present by 16 Dec, ignores future attendance', () => {
    // Dec 2026: 31 days - 4 Sundays (6, 13, 20, 27) - 1 holiday (25 Dec Christmas) = 26 working days.
    // From Dec 1 to Dec 16 (today): Dec 6 & Dec 13 are Sundays -> 14 working days.
    const holidayRows: WithId<Holiday>[] = [
      {
        id: 'h-xmas',
        date: '2026-12-25',
        name: 'Christmas',
        type: 'government',
        category: 'religious',
        isOptional: false,
        approvalStatus: 'approved',
        active: true,
      },
    ];

    const decWorkingDatesUpTo16 = [
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
    ];

    const attendanceRows: WithId<Attendance>[] = [
      ...decWorkingDatesUpTo16.map((d, idx) => {
        if (idx === 1) return makeWorkedDay(d, '10:30', '19:00', true); // Late is subset of Present
        if (idx === 2) return makeWorkedDay(d, '10:00', '13:00', false); // Half Day follows policy (< 4h -> counted present)
        return makeWorkedDay(d);
      }),
      // Future attendance record should NEVER be counted in Present
      makeWorkedDay('2026-12-18'),
    ];

    const hMap = holidayMap(holidayRows);
    const sharedInput = {
      month: '2026-12',
      today: '2026-12-16',
      joiningDate: '2026-12-01',
      attendanceRows,
      leaveRows: [],
      holidayRows,
      holidaysMap: hMap,
      config: DEFAULT_OFFICE_CONFIG,
    };

    const summaryResult = computeMonthlyAttendanceSummary(sharedInput);
    const model = buildMobileAttendanceMonthMap(sharedInput);

    expect(summaryResult.workingDays).toBe(26);
    // Pre-0012 rule while autoHalfDayCutoverDate is NULL: 10:00-13:00 counts as attended present (14)
    expect(summaryResult.summary).toEqual({ present: 14, late: 1, leave: 0, absent: 0, halfDay: 0 });
    expect(summaryResult.attendancePct).toBe(Math.round((14 / 26) * 100)); // 54%

    expect(model.workingDays).toBe(summaryResult.workingDays);
    expect(model.summary).toEqual(summaryResult.summary);
    expect(model.attendancePct).toBe(summaryResult.attendancePct);
  });

  it('does not double-subtract an approved holiday on a Sunday and excludes Off days from leave/absent', () => {
    const holidayRows: WithId<Holiday>[] = [
      {
        id: 'h-sun',
        date: '2026-12-20',
        name: 'Sunday Special',
        type: 'government',
        category: 'state',
        isOptional: false,
        approvalStatus: 'approved',
        active: true,
      },
      {
        id: 'h-xmas',
        date: '2026-12-25',
        name: 'Christmas',
        type: 'government',
        category: 'religious',
        isOptional: false,
        approvalStatus: 'approved',
        active: true,
      },
    ];

    // Legacy leave entry spanning Dec 24..26 (25 Dec is holiday) + Dec 20 Sunday: Off days excluded from Leave
    const leaveRows: WithId<LeaveRecord>[] = [
      {
        id: 'lv-span',
        employeeUid: 'emp-1',
        startDate: '2026-12-20',
        endDate: '2026-12-20',
        leaveType: 'Full Day',
        duration: 1,
        reason: 'Sunday overlap',
        status: 'approved',
        dates: ['2026-12-20', '2026-12-25'],
      },
      {
        id: 'lv-work',
        employeeUid: 'emp-1',
        startDate: '2026-12-24',
        endDate: '2026-12-26',
        leaveType: 'Multiple Days',
        duration: 2,
        reason: 'Year end',
        status: 'approved',
        dates: ['2026-12-24', '2026-12-25', '2026-12-26'],
      },
    ];

    const res = computeMonthlyAttendanceSummary({
      month: '2026-12',
      today: '2026-12-31',
      joiningDate: '2026-12-01',
      attendanceRows: [],
      leaveRows,
      holidayRows,
      holidaysMap: holidayMap(holidayRows),
      config: DEFAULT_OFFICE_CONFIG,
    });

    // 31 - 4 Sundays - 1 Friday holiday (25 Dec) = 26 (Dec 20 Sunday NOT double-subtracted!)
    expect(res.workingDays).toBe(26);
    // Dec 20 (Sunday) and Dec 25 (Christmas) are Off days: only Dec 24 & Dec 26 count toward Leave
    expect(res.summary.leave).toBe(2);
    // 26 working days minus 2 leave (Dec 24, 26) minus today Dec 31 (today without clock-in is not yet absent) = 23.
    expect(res.summary.absent).toBe(23);
  });

  it('never counts future dates or today (without clock-in) as absent, and excludes pending leave from Leave count', () => {
    const leaveRows: WithId<LeaveRecord>[] = [
      {
        id: 'lv-pend',
        employeeUid: 'emp-1',
        startDate: '2026-12-02',
        endDate: '2026-12-02',
        leaveType: 'Full Day',
        duration: 1,
        reason: 'Pending',
        status: 'pending',
        dates: ['2026-12-02'],
      },
      {
        id: 'lv-half',
        employeeUid: 'emp-1',
        startDate: '2026-12-03',
        endDate: '2026-12-03',
        leaveType: 'Half Day',
        duration: 0.5,
        reason: 'Morning errand',
        status: 'approved',
        dates: ['2026-12-03'],
      },
    ];

    const attendanceRows: WithId<Attendance>[] = [
      makeWorkedDay('2026-12-01'),
      // Worked afternoon on half-day leave date: counts Present + 0.5 Leave, not Absent
      makeWorkedDay('2026-12-03', '14:00', '19:00', false),
      // Imported Absent placeholder (no clockInAt) on Dec 4: must NOT count as Present
      {
        id: 'att-abs',
        employeeUid: 'emp-1',
        attendanceDate: '2026-12-04',
        clockInAt: undefined,
        clockOutAt: null,
        status: 'Absent',
        isLate: false,
        lateMinutes: 0,
        workingMinutes: 0,
      },
    ];

    // Today = 2026-12-04 (Friday). Past working days = Dec 1, 2, 3. Future = Dec 5..31.
    const model = buildMobileAttendanceMonthMap({
      month: '2026-12',
      today: '2026-12-04',
      joiningDate: '2026-12-01',
      attendanceRows,
      leaveRows,
      holidayRows: [],
      holidaysMap: new Map(),
      config: DEFAULT_OFFICE_CONFIG,
    });

    // Pending leave shows hollow ring on calendar, does not count in Leave, and Dec 2 is past working day with no attendance/approved leave -> Absent
    expect(model.byDate.get('2026-12-02')?.dotKind).toBe('pending_leave');
    expect(model.summary.leave).toBe(0.5);
    expect(model.summary.present).toBe(2); // Pre-0012 while cutover NULL: Dec 1 + Dec 3 = 2
    expect(model.summary.absent).toBe(1); // Only Dec 2 (Dec 4 is today, Dec 5+ are future)
    expect(model.byDate.get('2026-12-10')?.dotKind).toBeNull();
  });

  it('handles Saturdays according to office policy (working by default, excluded when off in policy)', () => {
    // Saturday 2026-12-05
    const satWorked = makeWorkedDay('2026-12-05', '10:05', '15:00', false);
    const leaveRows: WithId<LeaveRecord>[] = [
      {
        id: 'lv-sat',
        employeeUid: 'emp-1',
        startDate: '2026-12-12',
        endDate: '2026-12-12',
        leaveType: 'Full Day',
        duration: 1,
        reason: 'Saturday leave',
        status: 'approved',
        dates: ['2026-12-12'],
      },
    ];

    // 1) Default policy: Saturdays work (Dec 2026 has 4 Sundays, 0 holidays => 27 working days; Dec 5 present, Dec 12 leave)
    const defaultRes = computeMonthlyAttendanceSummary({
      month: '2026-12',
      today: '2026-12-15',
      joiningDate: '2026-12-01',
      attendanceRows: [satWorked],
      leaveRows,
      holidayRows: [],
      holidaysMap: new Map(),
      config: DEFAULT_OFFICE_CONFIG,
    });

    expect(defaultRes.workingDays).toBe(27);
    expect(defaultRes.summary.present).toBe(1);
    expect(defaultRes.summary.leave).toBe(1);
    // Past working days Dec 1..14 = 12 working days (excluding Sun 6, Sun 13): 1 present + 1 leave => 10 absent
    expect(defaultRes.summary.absent).toBe(10);

    // 2) Five-day week policy: Saturday schedule working = false (Dec 2026 has 4 Sundays + 4 Saturdays = 23 working days)
    const fiveDayConfig: OfficeConfig = {
      ...DEFAULT_OFFICE_CONFIG,
      schedule: DEFAULT_OFFICE_CONFIG.schedule.map((d, idx) => (idx === 6 ? { ...d, working: false } : d)),
    };

    const fiveDayRes = computeMonthlyAttendanceSummary({
      month: '2026-12',
      today: '2026-12-15',
      joiningDate: '2026-12-01',
      attendanceRows: [satWorked],
      leaveRows,
      holidayRows: [],
      holidaysMap: new Map(),
      config: fiveDayConfig,
    });

    expect(fiveDayRes.workingDays).toBe(23);
    // Saturday is an Off day -> neither leave nor attendance/absent counted in totals
    expect(fiveDayRes.summary.leave).toBe(0);
    expect(fiveDayRes.summary.absent).toBe(10); // Dec 1-4 (4) + Dec 7-11 (5) + Dec 14 (1) = 10 Mon-Fri days before Dec 15
  });

  it('renders stat cards as count /total with #64748B 13px semibold styling and per-month recompute cache', () => {
    const calComp = readFileSync(
      path.resolve('src/features/attendance/components/MobileAttendanceCalendar.tsx'),
      'utf8',
    );
    const css = readFileSync(path.resolve('src/styles/mobile.css'), 'utf8');
    const cacheHook = readFileSync(
      path.resolve('src/features/attendance/hooks/useAttendanceCalendarData.ts'),
      'utf8',
    );

    expect(calComp).toContain('m-att-stat-metric');
    expect(calComp).toContain('m-att-stat-total');
    expect(calComp).toContain('resolvedLateAllowance');
    expect(calComp).toContain('balanceAvailable');

    expect(css).toContain('.m-att-stat-total');
    expect(css).toContain('color: #64748b;');
    expect(css).toContain('font-size: 13px;');
    expect(css).toContain('font-weight: 600;');

    expect(cacheHook).toContain('monthModelCacheRef');
    expect(cacheHook).toContain('getCachedMonthModel');
    expect(cacheHook).toContain('subscribeCalendarCacheInvalidation');

    const homeComp = readFileSync(
      path.resolve('src/features/dashboard/employee/EmployeeHomeMobile.tsx'),
      'utf8',
    );
    const homeStatCard = readFileSync(
      path.resolve('src/features/dashboard/employee/components/home/StatCard.tsx'),
      'utf8',
    );
    expect(homeComp).toContain('computeMonthlyAttendanceSummary');
    expect(homeComp).not.toContain('countWorkingDaysSoFar');
    expect(homeComp).not.toContain('attendanceStats');
    expect(homeComp).toContain('total={String(totalWorkingDays)}');
    expect(homeComp).toContain('fmtDays(remainingBalance)');
    expect(homeComp).toContain('traineeLeaveDisplay.earnedText');
    expect(homeComp).toContain('total={String(freeAllowance)}');
    expect(homeStatCard).toContain('m-hstat-metric');
    expect(homeStatCard).toContain('m-hstat-total');
    expect(css).toContain('.m-hstat-total');
  });
});

describe('Attendance summary cards, client LOP allocation, and full-colour calendar M06J', () => {
  it('formats Leave card as used/earned ("1/2", "1.5/2", "2/2") and LOP as a plain number ("0", "1") with no slash', () => {
    const oneOfTwo = formatAttendanceSummaryCards({ used: 1, earned: 2, lopDays: 0 });
    expect(oneOfTwo.leaveText).toBe('1/2');
    expect(oneOfTwo.lopText).toBe('0');
    expect(oneOfTwo.lopText).not.toContain('/');

    const oneHalfOfTwo = formatAttendanceSummaryCards({ used: 1.5, earned: 2, lopDays: 0 });
    expect(oneHalfOfTwo.leaveText).toBe('1.5/2');

    const twoOfTwoWithLop = formatAttendanceSummaryCards({ used: 2, earned: 2, lopDays: 1 });
    expect(twoOfTwoWithLop.leaveText).toBe('2/2');
    expect(twoOfTwoWithLop.lopText).toBe('1');
    expect(twoOfTwoWithLop.lopText).not.toContain('/');
  });

  it('allocates LOP in date order for excess leave days, handles half days, keeps COUNT_UNEXCUSED_ABSENCE_AS_LOP false, and resets fresh on 1 Jan', () => {
    expect(COUNT_UNEXCUSED_ABSENCE_AS_LOP).toBe(false);

    const leavesYear2026: WithId<LeaveRecord>[] = [
      {
        id: 'l-nov',
        employeeUid: 'emp-1',
        startDate: '2026-11-10',
        endDate: '2026-11-11',
        leaveType: 'Multiple Days',
        duration: 2,
        reason: 'Paid days covered by earned=2',
        status: 'approved',
        dates: ['2026-11-10', '2026-11-11'],
      },
      {
        id: 'l-dec',
        employeeUid: 'emp-1',
        startDate: '2026-12-17',
        endDate: '2026-12-17',
        leaveType: 'Full Day',
        duration: 1,
        reason: '3rd leave day exceeds earned=2 -> LOP',
        status: 'approved',
        dates: ['2026-12-17'],
      },
    ];

    // Balance 2 with 3 leave days -> 1 LOP falling in Dec 2026, 0 in Nov 2026.
    const alloc3 = allocateLeaveYearWithLop({
      year: 2026,
      earnedBalance: 2,
      leaveRequests: leavesYear2026,
    });
    expect(alloc3.totalLopDays).toBe(1);
    expect(sumLopDaysForMonth(alloc3.lopByDate, '2026-11')).toBe(0);
    expect(sumLopDaysForMonth(alloc3.lopByDate, '2026-12')).toBe(1);
    expect(alloc3.lopByDate.get('2026-12-17')).toBe(1);

    // Balance left (earned 2, 1 leave day) -> 0 LOP.
    const allocOk = allocateLeaveYearWithLop({
      year: 2026,
      earnedBalance: 2,
      leaveRequests: [leavesYear2026[1]],
    });
    expect(allocOk.totalLopDays).toBe(0);

    // Half day over the balance -> 0.5 LOP.
    const halfOverLeaves: WithId<LeaveRecord>[] = [
      leavesYear2026[0],
      {
        id: 'l-half-over',
        employeeUid: 'emp-1',
        startDate: '2026-12-22',
        endDate: '2026-12-22',
        leaveType: 'Half Day',
        duration: 0.5,
        reason: 'Half day over balance',
        status: 'pending',
        dates: ['2026-12-22'],
      },
    ];
    const allocHalf = allocateLeaveYearWithLop({
      year: 2026,
      earnedBalance: 2,
      leaveRequests: halfOverLeaves,
    });
    expect(allocHalf.totalLopDays).toBe(0.5);
    expect(sumLopDaysForMonth(allocHalf.lopByDate, '2026-12')).toBe(0.5);

    // Fresh balance on 1 Jan 2027 (joined 21 Oct 2026, monthlyCredit 1 -> earned = 1 on 1 Jan 2027):
    // 2026 over-usage must NOT cause LOP on 1 Jan 2027 when 2027 leave fits inside fresh 2027 credit.
    const janLeave: WithId<LeaveRecord>[] = [
      ...leavesYear2026,
      {
        id: 'l-jan-2027',
        employeeUid: 'emp-1',
        startDate: '2027-01-05',
        endDate: '2027-01-05',
        leaveType: 'Full Day',
        duration: 1,
        reason: 'New year leave',
        status: 'approved',
        dates: ['2027-01-05'],
      },
    ];
    const janCredit = computeTraineeLeaveCredit({
      joinedDate: '2026-10-21',
      today: '2027-01-01',
      monthlyCredit: 1,
      leaveRequests: janLeave,
    });
    expect(janCredit.earned).toBe(1);
    expect(janCredit.used).toBe(1);
    expect(janCredit.available).toBe(0);

    const alloc2027 = allocateLeaveYearWithLop({
      year: 2027,
      earnedBalance: janCredit.earned,
      leaveRequests: janLeave,
    });
    expect(alloc2027.totalLopDays).toBe(0);
    expect(sumLopDaysForMonth(alloc2027.lopByDate, '2027-01')).toBe(0);
  });

  it('assigns full-colour cellTones with priority Holiday > LOP > Full leave > Late+half > Half > Late > Present and keeps Today ring on every status', () => {
    const holidayRows: WithId<Holiday>[] = [
      {
        id: 'h-gov',
        date: '2026-12-25',
        name: 'Christmas',
        type: 'government',
        category: 'religious',
        isOptional: false,
        approvalStatus: 'approved',
        active: true,
      },
    ];

    const leaveRows: WithId<LeaveRecord>[] = [
      // Dec 2: Full approved leave (covered by balance 2 -> leave #1)
      {
        id: 'l-1',
        employeeUid: 'emp-1',
        startDate: '2026-12-02',
        endDate: '2026-12-02',
        leaveType: 'Full Day',
        duration: 1,
        reason: 'Leave 1',
        status: 'approved',
        dates: ['2026-12-02'],
      },
      // Dec 4: Pending half day (covered by balance 2 -> pending #2, wait: becomes pending leave; uses remaining 0.5)
      // Wait: give earnedBalance=2.5 so Dec 2 (1) + Dec 4 (0.5) + Dec 8 (0.5) + Dec 10 (0.5) = 2.5 fit in balance,
      // and Dec 14 (1) + Dec 25 (holiday) are tested cleanly!
      {
        id: 'l-2',
        employeeUid: 'emp-1',
        startDate: '2026-12-04',
        endDate: '2026-12-04',
        leaveType: 'Half Day',
        duration: 0.5,
        reason: 'Half day only',
        status: 'approved',
        dates: ['2026-12-04'],
      },
      {
        id: 'l-3',
        employeeUid: 'emp-1',
        startDate: '2026-12-08',
        endDate: '2026-12-08',
        leaveType: 'Half Day',
        duration: 0.5,
        reason: 'Late + half day',
        status: 'approved',
        dates: ['2026-12-08'],
      },
      {
        id: 'l-4',
        employeeUid: 'emp-1',
        startDate: '2026-12-09',
        endDate: '2026-12-09',
        leaveType: 'Full Day',
        duration: 1,
        reason: 'Pending full leave',
        status: 'pending',
        dates: ['2026-12-09'],
      },
      // Dec 14: Exceeds earnedBalance (3.0) -> LOP! Even if worked late/present on Dec 14, LOP > Late > Present.
      {
        id: 'l-5-lop',
        employeeUid: 'emp-1',
        startDate: '2026-12-14',
        endDate: '2026-12-14',
        leaveType: 'Full Day',
        duration: 1,
        reason: 'Over balance LOP',
        status: 'approved',
        dates: ['2026-12-14'],
      },
      // Dec 25: Leave on holiday -> Holiday > LOP!
      {
        id: 'l-6-hol',
        employeeUid: 'emp-1',
        startDate: '2026-12-25',
        endDate: '2026-12-25',
        leaveType: 'Full Day',
        duration: 1,
        reason: 'On holiday',
        status: 'approved',
        dates: ['2026-12-25'],
      },
    ];

    const attendanceRows: WithId<Attendance>[] = [
      makeWorkedDay('2026-12-01', '09:55', '19:00', false), // Present
      makeWorkedDay('2026-12-03', '10:30', '19:00', true),  // Late
      makeWorkedDay('2026-12-04', '09:55', '14:00', false), // Half day (on-time)
      makeWorkedDay('2026-12-08', '10:30', '14:00', true),  // Late + half day
      makeWorkedDay('2026-12-14', '10:30', '19:00', true),  // Worked late on LOP day -> LOP wins!
    ];

    const hMap = holidayMap(holidayRows);
    const model = buildMobileAttendanceMonthMap({
      month: '2026-12',
      today: '2026-12-14',
      joiningDate: '2026-10-01',
      attendanceRows,
      leaveRows,
      earnedBalance: 3, // Dec 2 (1) + Dec 4 (0.5) + Dec 8 (0.5) + Dec 9 (1) = 3.0 -> Dec 14 & Dec 25 overflow!
      holidayRows,
      holidaysMap: hMap,
      config: DEFAULT_OFFICE_CONFIG,
    });

    expect(model.byDate.get('2026-12-01')?.cellTone).toBe('present');
    expect(model.byDate.get('2026-12-02')?.cellTone).toBe('leave');
    expect(model.byDate.get('2026-12-03')?.cellTone).toBe('late');
    expect(model.byDate.get('2026-12-04')?.cellTone).toBe('half_day');
    expect(model.byDate.get('2026-12-06')?.cellTone).toBe('sunday');
    expect(model.byDate.get('2026-12-08')?.cellTone).toBe('late_half_day');
    expect(model.byDate.get('2026-12-09')?.cellTone).toBe('pending_leave');
    expect(model.byDate.get('2026-12-10')?.cellTone).toBe('absent'); // Past workday with no clock-in/leave
    expect(model.byDate.get('2026-12-14')?.cellTone).toBe('lop'); // LOP > Late > Present
    expect(model.byDate.get('2026-12-14')?.isToday).toBe(true); // Today keeps LOP tone + Today ring!
    expect(model.byDate.get('2026-12-25')?.cellTone).toBe('holiday'); // Holiday > LOP
    expect(model.byDate.get('2026-12-25')?.isLopDay).toBe(false);
    expect(model.byDate.get('2026-12-28')?.cellTone).toBe('future');
    expect(model.lopDays).toBe(1); // Only Dec 14 (Dec 25 excluded as holiday)

    // Verify Today's ring preserves underlying status colour for each possible today state
    for (const [dateKey, expectedTone] of [
      ['2026-12-01', 'present'],
      ['2026-12-03', 'late'],
      ['2026-12-02', 'leave'],
      ['2026-12-04', 'half_day'],
      ['2026-12-08', 'late_half_day'],
      ['2026-12-25', 'holiday'],
    ] as const) {
      const mToday = buildMobileAttendanceMonthMap({
        month: '2026-12',
        today: dateKey,
        joiningDate: '2026-10-01',
        attendanceRows,
        leaveRows,
        earnedBalance: 3,
        holidayRows,
        holidaysMap: hMap,
        config: DEFAULT_OFFICE_CONFIG,
      });
      const entry = mToday.byDate.get(dateKey);
      expect(entry?.isToday).toBe(true);
      expect(entry?.cellTone).toBe(expectedTone);
    }

    // Verify Today before check-in keeps neutral 'future' background + isToday=true
    const mUncheckedToday = buildMobileAttendanceMonthMap({
      month: '2026-12',
      today: '2026-12-16',
      joiningDate: '2026-10-01',
      attendanceRows,
      leaveRows,
      earnedBalance: 3,
      holidayRows,
      holidaysMap: hMap,
      config: DEFAULT_OFFICE_CONFIG,
    });
    expect(mUncheckedToday.byDate.get('2026-12-16')?.isToday).toBe(true);
    expect(mUncheckedToday.byDate.get('2026-12-16')?.cellTone).toBe('future');
  });

  it('selects Sunday cell styles accurately (plain Sunday, Sunday worked, Sunday holiday, Sunday of another month)', () => {
    // Dec 2026 Sundays: Dec 6 (plain), Dec 13 (worked), Dec 20 (holiday), Jan 3 2027 (outside-month Sunday)
    const holidayRows: WithId<Holiday>[] = [
      {
        id: 'h-sun-20',
        date: '2026-12-20',
        name: 'Sunday Festival',
        type: 'government',
        category: 'state',
        isOptional: false,
        approvalStatus: 'approved',
        active: true,
      },
    ];
    const attendanceRows: WithId<Attendance>[] = [
      makeWorkedDay('2026-12-13', '10:00', '18:00', false),
    ];

    const model = buildMobileAttendanceMonthMap({
      month: '2026-12',
      today: '2026-12-22',
      joiningDate: '2026-10-01',
      attendanceRows,
      leaveRows: [],
      holidayRows,
      holidaysMap: holidayMap(holidayRows),
      config: DEFAULT_OFFICE_CONFIG,
    });

    const plainSundayCell = model.gridCells.find((c) => c.dateKey === '2026-12-06')!;
    expect(getCalendarCellPresentation(plainSundayCell)).toEqual({
      isOutside: false,
      toneClass: 'is-cell-sunday',
      showSundayMarker: false,
    });

    const workedSundayCell = model.gridCells.find((c) => c.dateKey === '2026-12-13')!;
    expect(getCalendarCellPresentation(workedSundayCell)).toEqual({
      isOutside: false,
      toneClass: 'is-cell-present',
      showSundayMarker: true,
    });

    const holidaySundayCell = model.gridCells.find((c) => c.dateKey === '2026-12-20')!;
    expect(getCalendarCellPresentation(holidaySundayCell)).toEqual({
      isOutside: false,
      toneClass: 'is-cell-holiday',
      showSundayMarker: true,
    });

    const otherMonthSundayCell = model.gridCells.find((c) => c.dateKey === '2027-01-03')!;
    expect(otherMonthSundayCell.inCurrentMonth).toBe(false);
    expect(getCalendarCellPresentation(otherMonthSundayCell)).toEqual({
      isOutside: true,
      toneClass: 'is-outside',
      showSundayMarker: false,
    });
  });

  it('classifies worked half day without leave as half_day_present (display-only, no LOP) and follows half-day priority', () => {
    const halfDayPresentOnly = makeWorkedDay('2026-12-07', '09:55', '15:00', false);
    const model = buildMobileAttendanceMonthMap({
      month: '2026-12',
      today: '2026-12-10',
      joiningDate: '2026-10-01',
      attendanceRows: [
        halfDayPresentOnly,
        makeWorkedDay('2026-12-08', '10:30', '13:00', true), // Late + worked half day + half leave
        makeWorkedDay('2026-12-09', '09:55', '13:00', false), // Present + worked half day + half leave
      ],
      leaveRows: [
        {
          id: 'l-half-late',
          employeeUid: 'emp-1',
          startDate: '2026-12-08',
          endDate: '2026-12-08',
          leaveType: 'Half Day',
          duration: 0.5,
          reason: 'Half day with late clock-in',
          status: 'approved',
          dates: ['2026-12-08'],
        },
        {
          id: 'l-half-present',
          employeeUid: 'emp-1',
          startDate: '2026-12-09',
          endDate: '2026-12-09',
          leaveType: 'Half Day',
          duration: 0.5,
          reason: 'Half day with on-time clock-in',
          status: 'approved',
          dates: ['2026-12-09'],
        },
      ],
      earnedBalance: 2,
      holidayRows: [],
      holidaysMap: new Map(),
      config: { ...DEFAULT_OFFICE_CONFIG, autoHalfDayCutoverDate: '2026-12-01' },
    });

    const halfOnlyEntry = model.byDate.get('2026-12-07');
    expect(halfOnlyEntry?.cellTone).toBe('half_day_present');
    expect(halfOnlyEntry?.halfDayVisual).toBe('half_day_present');
    expect(halfOnlyEntry?.summaryLabel).toBe('Half day');
    expect(halfOnlyEntry?.isLopDay).toBe(false);

    expect(model.byDate.get('2026-12-08')?.cellTone).toBe('late_half_day');
    expect(model.byDate.get('2026-12-09')?.cellTone).toBe('half_day');
    expect(model.lopDays).toBe(0);
    expect(model.summary.leave).toBe(1);
  });

  it('Week overview counts holiday_sandwich_leave/lop and sunday_sandwich_leave/lop identically to monthly summary', () => {
    const holidayRows: WithId<Holiday>[] = [
      {
        id: 'h-xmas',
        date: '2026-12-25',
        name: 'Christmas Day',
        type: 'government',
        category: 'national',
        isOptional: false,
        approvalStatus: 'approved',
        active: true,
      },
      {
        id: 'h-eve',
        date: '2027-01-01',
        name: 'New Year',
        type: 'government',
        category: 'national',
        isOptional: false,
        approvalStatus: 'approved',
        active: true,
      },
    ];
    const hMap = holidayMap(holidayRows);
    const weekDatesPaid = [
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
      '2026-12-24',
      '2026-12-25',
      '2026-12-26',
      '2026-12-27',
    ];

    // Case 1 & 3: holiday_sandwich_leave (Fri Dec 25) + sunday_sandwich_leave (Sun Dec 27),
    // tested with today = Dec 26 (Sun future) AND today = Dec 28 (Sun past).
    const paidLeaveReq: WithId<LeaveRecord> = {
      id: 'req-sat-paid',
      employeeUid: 'emp-1',
      startDate: '2026-12-26',
      endDate: '2026-12-26',
      leaveType: 'Full Day',
      duration: 1,
      reason: 'Casual leave',
      status: 'approved',
      dates: ['2026-12-26'],
      dayDetails: [{ date: '2026-12-26', portion: 1, isLop: false }],
    };
    const paidDerived = [
      {
        id: 'd-hol-paid',
        employeeId: 'emp-1',
        policyVersionId: null,
        chargeDate: '2026-12-25',
        chargeKind: 'holiday_sandwich' as const,
        portion: 1,
        paidPortion: 1,
        lopPortion: 0,
        isLop: false,
        sourceRequestIds: ['req-sat-paid'],
        sourceAttendanceIds: [],
        reasonCode: 'holiday_day_before',
        reasonText: 'Leave after Christmas',
        monthKey: '2026-12',
        status: 'active' as const,
      },
      {
        id: 'd-sun-paid',
        employeeId: 'emp-1',
        policyVersionId: null,
        chargeDate: '2026-12-27',
        chargeKind: 'sunday_sandwich' as const,
        portion: 1,
        paidPortion: 1,
        lopPortion: 0,
        isLop: false,
        sourceRequestIds: ['req-sat-paid'],
        sourceAttendanceIds: [],
        reasonCode: 'sat_leave',
        reasonText: 'Saturday leave sandwich',
        monthKey: '2026-12',
        status: 'active' as const,
      },
    ];

    const paidDaysFutureSun = buildMobileAttendanceDaysList({
      dates: weekDatesPaid,
      today: '2026-12-26',
      joiningDate: '2026-10-01',
      attendanceRows: [
        makeWorkedDay('2026-12-21'),
        makeWorkedDay('2026-12-22'),
        makeWorkedDay('2026-12-23'),
        makeWorkedDay('2026-12-24'),
      ],
      leaveRows: [paidLeaveReq],
      derivedDays: paidDerived,
      earnedBalance: 4,
      holidayRows,
      holidaysMap: hMap,
      config: DEFAULT_OFFICE_CONFIG,
    });
    expect(paidDaysFutureSun.find((d) => d.dateKey === '2026-12-25')?.cellTone).toBe('holiday_sandwich_leave');
    expect(paidDaysFutureSun.find((d) => d.dateKey === '2026-12-27')?.cellTone).toBe('sandwich_leave');
    expect(computeWeeklyAttendanceOverview(paidDaysFutureSun)).toEqual({
      present: 4,
      late: 0,
      absent: 0,
      leave: 3, // Sat 26 (1) + Fri 25 holiday sandwich (1) + Sun 27 sandwich even while upcoming (1)
      holiday: 1,
    });

    // Case 2 & 4: holiday_sandwich_lop (Fri Dec 25, LOP) + sunday_sandwich_lop (Sun Dec 27, LOP)
    // tested with today = Dec 28 (Sun past — previously LOP Sunday wrongly counted as Leave!).
    const shortBalLeaveReq: WithId<LeaveRecord> = {
      id: 'req-sat-short',
      employeeUid: 'emp-1',
      startDate: '2026-12-26',
      endDate: '2026-12-26',
      leaveType: 'Full Day',
      duration: 1,
      reason: 'Casual leave',
      status: 'approved',
      dates: ['2026-12-26'],
      dayDetails: [{ date: '2026-12-26', portion: 1, isLop: false }],
    };
    const lopDerived = [
      {
        id: 'd-hol-lop',
        employeeId: 'emp-1',
        policyVersionId: null,
        chargeDate: '2026-12-25',
        chargeKind: 'holiday_sandwich' as const,
        portion: 1,
        paidPortion: 0,
        lopPortion: 1,
        isLop: true,
        sourceRequestIds: ['req-sat-short'],
        sourceAttendanceIds: [],
        reasonCode: 'holiday_day_before',
        reasonText: 'Leave after Christmas (LOP)',
        monthKey: '2026-12',
        status: 'active' as const,
      },
      {
        id: 'd-sun-lop',
        employeeId: 'emp-1',
        policyVersionId: null,
        chargeDate: '2026-12-27',
        chargeKind: 'sunday_sandwich' as const,
        portion: 1,
        paidPortion: 0,
        lopPortion: 1,
        isLop: true,
        sourceRequestIds: ['req-sat-short'],
        sourceAttendanceIds: [],
        reasonCode: 'sat_leave',
        reasonText: 'Saturday leave sandwich (LOP)',
        monthKey: '2026-12',
        status: 'active' as const,
      },
    ];

    const lopWeekDays = buildMobileAttendanceDaysList({
      dates: weekDatesPaid,
      today: '2026-12-28',
      joiningDate: '2026-10-01',
      attendanceRows: [
        makeWorkedDay('2026-12-21'),
        makeWorkedDay('2026-12-22'),
        makeWorkedDay('2026-12-23'),
        makeWorkedDay('2026-12-24'),
      ],
      leaveRows: [shortBalLeaveReq],
      derivedDays: lopDerived,
      earnedBalance: 1,
      holidayRows,
      holidaysMap: hMap,
      config: DEFAULT_OFFICE_CONFIG,
    });
    expect(lopWeekDays.find((d) => d.dateKey === '2026-12-25')?.cellTone).toBe('holiday_sandwich_lop');
    expect(lopWeekDays.find((d) => d.dateKey === '2026-12-27')?.cellTone).toBe('sandwich_lop');
    expect(computeWeeklyAttendanceOverview(lopWeekDays)).toEqual({
      present: 4,
      late: 0,
      absent: 0,
      leave: 1, // Only Sat 26 paid leave counts; LOP holiday (0) and LOP Sunday (0) never count as Leave
      holiday: 1,
    });

    // Monthly summary exact parity check across all working/derived/sandwich scenarios
    const mixedMonth = buildMobileAttendanceMonthMap({
      month: '2026-12',
      today: '2026-12-28',
      joiningDate: '2026-10-01',
      attendanceRows: [
        makeWorkedDay('2026-12-21'),
        makeWorkedDay('2026-12-22', '10:35', '19:00', true),
        makeWorkedDay('2026-12-23'),
        makeWorkedDay('2026-12-24'),
      ],
      leaveRows: [shortBalLeaveReq],
      derivedDays: lopDerived,
      earnedBalance: 1,
      holidayRows,
      holidaysMap: hMap,
      config: DEFAULT_OFFICE_CONFIG,
    });
    const fullMonthAsOverview = computeWeeklyAttendanceOverview(mixedMonth.days);
    expect(mixedMonth.summary).toMatchObject({
      present: fullMonthAsOverview.present,
      late: fullMonthAsOverview.late,
      leave: fullMonthAsOverview.leave,
      absent: fullMonthAsOverview.absent,
    });
  });
});
