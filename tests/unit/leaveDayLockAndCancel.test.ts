import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HeroCard } from '@/features/dashboard/employee/components/home/HeroCard';
import { resolveHomeShiftLeaveState } from '@/features/dashboard/employee/utils/todayLeaveState';
import { PastLeaveCancelNotice } from '@/features/leave/components/PastLeaveCancelNotice';
import { canCancelLeaveOnDate, isPastLeaveCancelLocked } from '@/lib/leaveRules';
import type { WithId } from '@/services/supabase/realtime';
import type { LeaveRecord } from '@/types';

const TODAY = '2026-12-19';

function makeLeave(overrides: Partial<WithId<LeaveRecord>> = {}): WithId<LeaveRecord> {
  return {
    id: 'lr-1',
    employeeUid: 'u-1',
    startDate: TODAY,
    endDate: TODAY,
    leaveType: 'Full Day',
    leaveTypeName: 'Casual Leave',
    duration: 1,
    reason: 'Family event',
    status: 'approved',
    dates: [TODAY],
    ...overrides,
  };
}

describe('Leave Day Check-in Lock & Start-Date Cancel Enforcement', () => {
  it('enforces full-day leave check-in lock and past-date cancel lock in migration 202612190002', () => {
    const sql = readFileSync(
      'supabase/migrations/202612190002_leave_day_checkin_lock_and_cancel_rules.sql',
      'utf8',
    );

    // 1. Check-in blocked on full-day leave day, half-day excluded
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.clock_in(p_custom_time TIMESTAMPTZ DEFAULT NULL)');
    expect(sql).toContain("lr.status = 'approved'");
    expect(sql).toContain("lr.duration_mode <> 'half_day'");
    expect(sql).toContain('COALESCE(lrd.portion, 1.0) >= 1.0');
    expect(sql).toContain('LEAVE_DAY_CHECKIN_BLOCKED');
    expect(sql).toContain('You are on leave today. Cancel your leave to check in.');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.clock_in(TIMESTAMPTZ) FROM PUBLIC, anon;');

    // 2. Apply leave rejects full-day leave if date already has check-in
    expect(sql).toContain("IF p_duration_mode <> 'half_day' THEN");
    expect(sql).toContain('AND a.clock_in_at IS NOT NULL');
    expect(sql).toContain('You have already checked in on this date.');
    expect(sql).toContain('CHECKIN_ALREADY_RECORDED');

    // 3. Cancel enforces start_date >= current IST date with LEAVE_CANCEL_NOT_ALLOWED
    expect(sql).toContain('IF v_req.start_date < v_today THEN');
    expect(sql).toContain('This leave date has passed and cannot be cancelled.');
    expect(sql).toContain('LEAVE_CANCEL_NOT_ALLOWED');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.cancel_leave_request(UUID, TEXT) FROM PUBLIC, anon;');
    expect(sql).toContain('SET search_path = public');
  });

  it('blocks check-in on full-day leave, allows on half-day leave, and unlocks after cancel', () => {
    const fullLeave = makeLeave();
    const lockedState = resolveHomeShiftLeaveState({
      today: TODAY,
      clockedIn: false,
      blockedReason: null,
      leaveRows: [fullLeave],
    });
    expect(lockedState.kind).toBe('on_leave_full');

    const lockedHtml = renderToStaticMarkup(
      createElement(HeroCard, {
        shiftTitle: 'Saturday Shift',
        shiftRange: '10:00 AM – 03:00 PM',
        clockedIn: false,
        clockedOut: false,
        workedSeconds: 0,
        targetSeconds: 9 * 3600,
        checkInText: '—:—',
        checkOutText: '—:—',
        totalMinutes: 0,
        blockedReason: null,
        leaveState: lockedState,
        busy: false,
        loading: false,
        error: null,
        onRetry: () => {},
        onCheckIn: () => {},
        onCheckOut: () => {},
        onCancelLeave: () => {},
      }),
    );
    expect(lockedHtml).toContain('aria-disabled="true"');
    expect(lockedHtml).toContain('Locked · on leave');

    // Half-day leave: check-in circle stays enabled
    const halfState = resolveHomeShiftLeaveState({
      today: TODAY,
      clockedIn: false,
      blockedReason: null,
      leaveRows: [makeLeave({ leaveType: 'Half Day', duration: 0.5 })],
    });
    expect(halfState.kind).toBe('on_leave_half');

    const halfHtml = renderToStaticMarkup(
      createElement(HeroCard, {
        shiftTitle: 'Saturday Shift',
        shiftRange: '10:00 AM – 03:00 PM',
        clockedIn: false,
        clockedOut: false,
        workedSeconds: 0,
        targetSeconds: 9 * 3600,
        checkInText: '—:—',
        checkOutText: '—:—',
        totalMinutes: 0,
        blockedReason: null,
        leaveState: halfState,
        busy: false,
        loading: false,
        error: null,
        onRetry: () => {},
        onCheckIn: () => {},
        onCheckOut: () => {},
      }),
    );
    expect(halfHtml).not.toContain('Locked · on leave');
    expect(halfHtml).toContain('Start Your Day');

    // Cancelled leave: check-in allowed again
    const reopenedState = resolveHomeShiftLeaveState({
      today: TODAY,
      clockedIn: false,
      blockedReason: null,
      leaveRows: [makeLeave({ status: 'cancelled' })],
    });
    expect(reopenedState.kind).toBe('ready');
    expect(reopenedState.showTodayLeaveButton).toBe(true);
  });

  it('allows cancel on the leave day and before it, blocks the day after, and renders locked notice', () => {
    const yesterdayLeave = { status: 'approved', startDate: '2026-12-18' };
    const todayLeave = { status: 'approved', startDate: '2026-12-19' };
    const futureLeave = { status: 'approved', startDate: '2026-12-22' };
    const cancelledToday = { status: 'cancelled', startDate: '2026-12-19' };

    expect(canCancelLeaveOnDate(yesterdayLeave, TODAY)).toBe(false);
    expect(isPastLeaveCancelLocked(yesterdayLeave, TODAY)).toBe(true);

    expect(canCancelLeaveOnDate(todayLeave, TODAY)).toBe(true);
    expect(isPastLeaveCancelLocked(todayLeave, TODAY)).toBe(false);

    expect(canCancelLeaveOnDate(futureLeave, TODAY)).toBe(true);
    expect(isPastLeaveCancelLocked(futureLeave, TODAY)).toBe(false);

    expect(canCancelLeaveOnDate(cancelledToday, TODAY)).toBe(false);
    expect(isPastLeaveCancelLocked(cancelledToday, TODAY)).toBe(false);

    const lockedHtml = renderToStaticMarkup(createElement(PastLeaveCancelNotice));
    expect(lockedHtml).toContain(
      'Cancel is not available. This leave date has passed. Leave can only be cancelled on the leave day or before it. Ask HR if a correction is needed.',
    );
    expect(lockedHtml).toContain('disabled=""');
    expect(lockedHtml).toContain('aria-disabled="true"');
    expect(lockedHtml).toContain('Cancel leave');

    // Verify all cancel surfaces wire the shared helper and unlock strings
    const cancelSheetSrc = readFileSync('src/features/leave/components/CancelLeaveSheet.tsx', 'utf8');
    const homeMobileSrc = readFileSync('src/features/dashboard/employee/EmployeeHomeMobile.tsx', 'utf8');
    const recordLeaveSrc = readFileSync('src/features/leave/pages/RecordLeavePage.tsx', 'utf8');
    const dayDetailSrc = readFileSync('src/features/attendance/components/DayDetailSheet.tsx', 'utf8');
    const leaveHistorySrc = readFileSync('src/features/leave/pages/LeaveHistoryPage.tsx', 'utf8');

    expect(cancelSheetSrc).toContain("Cancel today's leave?");
    expect(cancelSheetSrc).toContain('Check-in unlocks after you cancel.');
    expect(cancelSheetSrc).toContain('Leave cancelled. Check-in is open now.');
    expect(homeMobileSrc).toContain('Leave cancelled. Check-in is open now.');
    expect(recordLeaveSrc).toContain('PastLeaveCancelNotice');
    expect(recordLeaveSrc).toContain('canCancelLeaveOnDate');
    expect(dayDetailSrc).toContain('PastLeaveCancelNotice');
    expect(dayDetailSrc).toContain('canCancelLeaveOnDate');
    expect(leaveHistorySrc).toContain('canCancelLeaveOnDate');
  });
});
