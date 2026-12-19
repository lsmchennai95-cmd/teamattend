import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HeroCard } from '@/features/dashboard/employee/components/home/HeroCard';
import { resolveHomeShiftLeaveState } from '@/features/dashboard/employee/utils/todayLeaveState';
import { previewLopSplit } from '@/lib/leaveRules';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { clockInBlockedReason } from '@/services/supabase/attendance.service';
import type { WithId } from '@/services/supabase/realtime';
import type { LeaveRecord } from '@/types';

const TODAY = '2026-12-19'; // Saturday (working day)
const SUNDAY = '2026-12-20'; // Sunday (weekly off)
const HOLIDAY_DATE = '2026-12-25';

function makeLeave(overrides: Partial<WithId<LeaveRecord>> = {}): WithId<LeaveRecord> {
  return {
    id: 'leave-today-1',
    employeeUid: 'emp-1',
    startDate: TODAY,
    endDate: TODAY,
    leaveType: 'Full Day',
    leaveTypeName: 'Casual Leave',
    duration: 1,
    reason: 'Personal errand',
    status: 'approved',
    dates: [TODAY],
    ...overrides,
  };
}

function renderHero(leaveState: ReturnType<typeof resolveHomeShiftLeaveState>, overrides: {
  clockedIn?: boolean;
  clockedOut?: boolean;
  blockedReason?: string | null;
} = {}) {
  return renderToStaticMarkup(
    createElement(HeroCard, {
      shiftTitle: 'Saturday Shift',
      shiftRange: '10:00 AM – 03:00 PM',
      clockedIn: overrides.clockedIn ?? false,
      clockedOut: overrides.clockedOut ?? false,
      workedSeconds: 0,
      targetSeconds: 9 * 3600,
      checkInText: '—:—',
      checkOutText: '—:—',
      totalMinutes: 0,
      blockedReason: overrides.blockedReason ?? null,
      leaveState,
      busy: false,
      loading: false,
      error: null,
      onRetry: () => {},
      onCheckIn: () => {},
      onCheckOut: () => {},
      onTodayLeave: () => {},
      onCancelLeave: () => {},
    }),
  );
}

describe("Home Shift Card — Today's leave states & integration contracts", () => {
  it('1) not checked in (working day, no leave): shows Check-in circle, 0% progress, or divider, and Today’s leave button', () => {
    const blockedReason = clockInBlockedReason(TODAY, DEFAULT_OFFICE_CONFIG, new Map());
    expect(blockedReason).toBeNull();

    const state = resolveHomeShiftLeaveState({
      today: TODAY,
      clockedIn: false,
      blockedReason,
      leaveRows: [],
    });

    expect(state.kind).toBe('ready');
    expect(state.showTodayLeaveButton).toBe(true);
    expect(state.showOnLeaveCard).toBe(false);
    expect(state.showHalfDayChip).toBe(false);

    const html = renderHero(state, { blockedReason });
    expect(html).toContain('Not Checked In');
    expect(html).toContain('Check-in');
    expect(html).toContain('Today&#x27;s Progress');
    expect(html).toContain('0%');
    expect(html).toContain('0h 0m / 9h 0m');
    expect(html).toContain('>or<');
    expect(html).toContain('Today&#x27;s leave');
    expect(html).toContain('aria-label="Apply for today&#x27;s leave"');
  });

  it('2) leave applied (full day): locks Check-in circle, shows On Leave chip, You’re on leave today, and Cancel leave button', () => {
    const fullLeave = makeLeave();
    const state = resolveHomeShiftLeaveState({
      today: TODAY,
      clockedIn: false,
      blockedReason: null,
      leaveRows: [fullLeave],
    });

    expect(state.kind).toBe('on_leave_full');
    expect(state.showOnLeaveCard).toBe(true);
    expect(state.showTodayLeaveButton).toBe(false);
    expect(state.canCancelTodayLeave).toBe(true);

    if (state.kind === 'on_leave_full') {
      expect(state.leaveTypeLine).toBe('Casual Leave · Full day');
      expect(state.appliedLine).toBe('Cancel your leave to check in.');
    }

    const html = renderHero(state);
    expect(html).toContain('On Leave');
    expect(html).not.toContain('Not Checked In');
    expect(html).toContain('is-locked-leave');
    expect(html).toContain('disabled=""');
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain('Locked · on leave');
    expect(html).toContain('You&#x27;re on leave today');
    expect(html).toContain('Casual Leave · Full day');
    expect(html).toContain('Cancel your leave to check in.');
    expect(html).toContain('Cancel leave');
    expect(html).not.toContain('home-today-leave-btn');

    // Multi-day leave that started earlier cannot be self-cancelled from today
    const earlierMultiDay = resolveHomeShiftLeaveState({
      today: TODAY,
      clockedIn: false,
      blockedReason: null,
      leaveRows: [
        makeLeave({
          id: 'leave-multi',
          startDate: '2026-12-18',
          endDate: TODAY,
          leaveType: 'Multiple Days',
          duration: 2,
          dates: ['2026-12-18', TODAY],
        }),
      ],
    });
    expect(earlierMultiDay.kind).toBe('on_leave_full');
    expect(earlierMultiDay.canCancelTodayLeave).toBe(false);
    const multiHtml = renderHero(earlierMultiDay);
    expect(multiHtml).toContain('is-locked-leave');
    expect(multiHtml).not.toContain('home-cancel-leave-btn');
  });

  it('3) leave applied (half day): keeps Check-in circle enabled, shows Half day leave chip, hides Today’s leave button', () => {
    const halfLeave = makeLeave({
      leaveType: 'Half Day',
      duration: 0.5,
      session: 'pm',
    });
    const state = resolveHomeShiftLeaveState({
      today: TODAY,
      clockedIn: false,
      blockedReason: null,
      leaveRows: [halfLeave],
    });

    expect(state.kind).toBe('on_leave_half');
    expect(state.showHalfDayChip).toBe(true);
    expect(state.showOnLeaveCard).toBe(false);
    expect(state.showTodayLeaveButton).toBe(false);

    const html = renderHero(state);
    expect(html).toContain('m-hero-checkin-circle');
    expect(html).not.toContain('is-locked-leave');
    expect(html).toContain('Half day leave');
    expect(html).not.toContain('home-today-leave-btn');
    expect(html).not.toContain('You&#x27;re on leave today');
  });

  it('4) cancel leave returns to the NOT CHECKED IN state with Today’s leave button restored', () => {
    const cancelledLeave = makeLeave({ status: 'cancelled' });
    const state = resolveHomeShiftLeaveState({
      today: TODAY,
      clockedIn: false,
      blockedReason: null,
      leaveRows: [cancelledLeave],
    });

    expect(state.kind).toBe('ready');
    expect(state.todayLeave).toBeNull();
    expect(state.showTodayLeaveButton).toBe(true);

    const html = renderHero(state);
    expect(html).toContain('Not Checked In');
    expect(html).not.toContain('is-locked-leave');
    expect(html).toContain('Today&#x27;s leave');
  });

  it('5) 0 balance triggers LOP split warning via existing leaveRules helper', () => {
    const fullDayWithZeroBalance = previewLopSplit({
      days: [{ portion: 1 }],
      available: 0,
      countsTowardBalance: true,
    });
    expect(fullDayWithZeroBalance).toEqual({
      totalDays: 1,
      paidDays: 0,
      lopDays: 1,
      hasLop: true,
      balanceAfter: 0,
    });

    const halfDayWithZeroBalance = previewLopSplit({
      days: [{ portion: 0.5 }],
      available: 0,
      countsTowardBalance: true,
    });
    expect(halfDayWithZeroBalance).toEqual({
      totalDays: 0.5,
      paidDays: 0,
      lopDays: 0.5,
      hasLop: true,
      balanceAfter: 0,
    });
  });

  it('6) Sunday and holiday hide Today’s leave button', () => {
    const sundayReason = clockInBlockedReason(SUNDAY, DEFAULT_OFFICE_CONFIG, new Map());
    expect(sundayReason).toBeTruthy();

    const sundayState = resolveHomeShiftLeaveState({
      today: SUNDAY,
      clockedIn: false,
      blockedReason: sundayReason,
      leaveRows: [],
    });
    expect(sundayState.kind).toBe('day_off');
    expect(sundayState.showTodayLeaveButton).toBe(false);

    const sundayHtml = renderHero(sundayState, { blockedReason: sundayReason });
    expect(sundayHtml).toContain('Day Off');
    expect(sundayHtml).not.toContain('Today&#x27;s leave');

    const holidayReason = clockInBlockedReason(
      HOLIDAY_DATE,
      DEFAULT_OFFICE_CONFIG,
      new Map([[HOLIDAY_DATE, 'Christmas']]),
    );
    expect(holidayReason).toBeTruthy();
    const holidayState = resolveHomeShiftLeaveState({
      today: HOLIDAY_DATE,
      clockedIn: false,
      blockedReason: holidayReason,
      leaveRows: [],
    });
    expect(holidayState.kind).toBe('day_off');
    expect(holidayState.showTodayLeaveButton).toBe(false);
  });

  it('7) checked-in state shows no Today’s leave UI', () => {
    const state = resolveHomeShiftLeaveState({
      today: TODAY,
      clockedIn: true,
      blockedReason: null,
      leaveRows: [],
    });
    expect(state.kind).toBe('checked_in');
    expect(state.showTodayLeaveButton).toBe(false);

    const html = renderHero(state, { clockedIn: true });
    expect(html).not.toContain('Today&#x27;s leave');
    expect(html).toContain('Check-out');
  });

  it('wires routes, BottomNav active matching, CSS styling (#2E1A8C, z-index 3, 46px), required reason, and calendar date deep link', () => {
    const routerSrc = readFileSync('src/app/router/AppRouter.tsx', 'utf8');
    const bottomNavSrc = readFileSync('src/components/mobile/BottomNav.tsx', 'utf8');
    const todayLeavePageSrc = readFileSync('src/features/leave/pages/TodayLeavePage.tsx', 'utf8');
    const applyFormSrc = readFileSync('src/features/leave/components/ApplyLeaveForm.tsx', 'utf8');
    const homeMobileSrc = readFileSync('src/features/dashboard/employee/EmployeeHomeMobile.tsx', 'utf8');
    const myAttendanceSrc = readFileSync('src/features/attendance/pages/MyAttendancePage.tsx', 'utf8');
    const mobileCss = readFileSync('src/styles/mobile.css', 'utf8');

    expect(routerSrc).toContain('path="dashboard/today-leave" element={<TodayLeavePage />}');
    expect(bottomNavSrc).toContain("path: '/employee/dashboard'");

    expect(todayLeavePageSrc).toContain('title="Today\'s leave"');
    expect(todayLeavePageSrc).toContain('backTo="/employee/dashboard"');
    expect(todayLeavePageSrc).toContain('reasonRequired');
    expect(todayLeavePageSrc).toContain('ApplyLeaveForm');
    expect(applyFormSrc).toContain('Please enter a reason for your leave.');
    expect(applyFormSrc).toContain('apply-leave-lop-warning');

    expect(homeMobileSrc).toContain("navigate('/employee/dashboard/today-leave')");
    expect(homeMobileSrc).toContain('CancelLeaveSheet');
    expect(myAttendanceSrc).toContain("searchParams.get('date')");

    expect(mobileCss).toContain('.m-hero-today-leave-btn');
    expect(mobileCss).toContain('height: 46px;');
    expect(mobileCss).toContain('border-radius: 14px;');
    expect(mobileCss).toContain('background: #2e1a8c;');
    expect(mobileCss).toContain('border: 1.5px solid #ffffff;');
    expect(mobileCss).toContain('z-index: 3;');
  });
});
