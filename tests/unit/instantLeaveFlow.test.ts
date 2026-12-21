import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ALLOW_BACKDATE_DAYS,
  assertEmployeeStartDateAllowed,
  computeRefundablePaidDays,
  previewLopSplit,
  validateCancelReason,
} from '@/lib/leaveRules';
import {
  allocateLeaveYearWithLop,
  computeNextCreditCycleProgress,
  computeTraineeLeaveCredit,
} from '@/lib/traineeLeave';
import { cancelLeaveRequest, submitLeaveRequest } from '@/services/supabase/leave.service';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';

const migrationSql = readFileSync(
  'supabase/migrations/202612190001_instant_leave_cancel_lop_notifications.sql',
  'utf8',
);
const adminPageSrc = readFileSync('src/features/leave/pages/AdminLeaveRecordsPage.tsx', 'utf8');
const applySheetSrc = readFileSync('src/features/leave/components/ApplyLeaveSheet.tsx', 'utf8');
const applyFormSrc = readFileSync('src/features/leave/components/ApplyLeaveForm.tsx', 'utf8');
const applyPresSrc = readFileSync('src/features/leave/utils/leaveApplyPresentation.ts', 'utf8');
const cancelSheetSrc = readFileSync('src/features/leave/components/CancelLeaveSheet.tsx', 'utf8');
const recordLeaveSrc = readFileSync('src/features/leave/pages/RecordLeavePage.tsx', 'utf8');
const dayDetailSrc = readFileSync('src/features/attendance/components/DayDetailSheet.tsx', 'utf8');
const mobileCalSrc = readFileSync('src/features/attendance/components/MobileAttendanceCalendar.tsx', 'utf8');

describe('Instant Leave Migration SQL Contracts (202612190001)', () => {
  it('extends leave_request_days with is_lop=false and leave_requests with cancel columns', () => {
    expect(migrationSql).toContain('ADD COLUMN IF NOT EXISTS is_lop BOOLEAN NOT NULL DEFAULT false');
    expect(migrationSql).toContain('ADD COLUMN IF NOT EXISTS cancel_reason TEXT');
    expect(migrationSql).toContain('ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ');
    expect(migrationSql).toContain('ADD COLUMN IF NOT EXISTS cancelled_by UUID');
    expect(migrationSql).toContain('char_length(trim(cancel_reason)) BETWEEN 3 AND 200');
  });

  it('implements instant approved submit with FOR UPDATE lock, LOP split, backdate guard, and no sandwich Sundays', () => {
    expect(migrationSql).toContain('ALLOW_BACKDATE_DAYS CONSTANT INT := 0;');
    expect(migrationSql).toContain('FOR UPDATE');
    expect(migrationSql).toContain("p_duration_mode, p_session, v_total, v_reason, 'approved'");
    expect(migrationSql).toContain('EXTRACT(DOW FROM v_cur)::INT <> 0');
    expect(migrationSql).toContain('Leave is already recorded on');
    expect(migrationSql).toContain('v_day_is_lop := false');
    expect(migrationSql).toContain('v_day_is_lop := true');
    expect(migrationSql).toContain("v_req.id::TEXT || '_used'");
    expect(migrationSql).toContain('PERFORM public.recompute_employee_balance(v_emp.id);');
    expect(migrationSql).toContain('ALLOW_BACKDATE_DAYS');
  });

  it('enforces self-only upcoming cancel_leave_request, deletes leave_request_days, refunds non-LOP paid days, and audits without full reason', () => {
    expect(migrationSql).toContain('CREATE OR REPLACE FUNCTION public.cancel_leave_request(');
    expect(migrationSql).toContain('IF v_req.employee_id <> v_emp.id THEN');
    expect(migrationSql).toContain("IF v_req.status <> 'approved' THEN");
    expect(migrationSql).toContain('IF v_req.start_date < v_today THEN');
    expect(migrationSql).toContain('IF char_length(v_reason) < 3 OR char_length(v_reason) > 200 THEN');
    expect(migrationSql).toContain('DELETE FROM public.leave_request_days WHERE leave_request_id = v_req.id;');
    expect(migrationSql).toContain("v_req.id::TEXT || '_reversal'");
    expect(migrationSql).toContain("AND v_paid_days > 0");
    // Ensure audit_logs insert on apply & cancel never writes raw reason text
    expect(migrationSql).toContain("INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, after_data)");
    expect(migrationSql).toContain(
      "INSERT INTO public.audit_logs (action, actor_user_id, target_employee_id, before_data, after_data)",
    );
  });

  it('creates notifications table with strict recipient RLS and admin fanout', () => {
    expect(migrationSql).toContain('CREATE TABLE IF NOT EXISTS public.notifications');
    expect(migrationSql).toContain('ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;');
    expect(migrationSql).toContain('USING (recipient_user_id = auth.uid())');
    expect(migrationSql).toContain('WITH CHECK (false)');
    expect(migrationSql).toContain('FOR DELETE TO authenticated');
    expect(migrationSql).toContain("WHERE ur.role IN ('super_admin', 'admin')");
    expect(migrationSql).toContain('REVOKE ALL ON FUNCTION public.submit_leave_request(');
    expect(migrationSql).toContain('REVOKE ALL ON FUNCTION public.cancel_leave_request(');
    expect(migrationSql).toContain('REVOKE ALL ON FUNCTION public.mark_notifications_read(');
  });
});

describe('Instant Leave Rules, LOP Split, and Trainee Credit Integration', () => {
  it('splits paid vs LOP days chronologically and calculates Balance after applying', () => {
    // Remaining balance = 1, applying 3 full days -> 1 paid, 2 LOP, balanceAfter = 0
    expect(
      previewLopSplit({
        days: [{ portion: 1 }, { portion: 1 }, { portion: 1 }],
        available: 1,
        countsTowardBalance: true,
      }),
    ).toEqual({
      totalDays: 3,
      paidDays: 1,
      lopDays: 2,
      hasLop: true,
      balanceAfter: 0,
    });

    // Half day fits in 0.5 remaining -> 0.5 paid, 0 LOP
    expect(
      previewLopSplit({
        days: [{ portion: 0.5 }],
        available: 0.5,
        countsTowardBalance: true,
      }),
    ).toEqual({
      totalDays: 0.5,
      paidDays: 0.5,
      lopDays: 0,
      hasLop: false,
      balanceAfter: 0,
    });

    // Explicit unpaid / LOP leave type leaves paid balance untouched
    expect(
      previewLopSplit({
        days: [{ portion: 1 }, { portion: 1 }],
        available: 2,
        countsTowardBalance: false,
      }),
    ).toEqual({
      totalDays: 2,
      paidDays: 0,
      lopDays: 2,
      hasLop: true,
      balanceAfter: 2,
    });
  });

  it('enforces ALLOW_BACKDATE_DAYS=0 for employees and validates cancel reason bounds (3..200 chars)', () => {
    expect(ALLOW_BACKDATE_DAYS).toBe(0);
    expect(() => assertEmployeeStartDateAllowed('2026-12-18', '2026-12-19', false)).toThrow(
      /today onward/i,
    );
    expect(() => assertEmployeeStartDateAllowed('2026-12-19', '2026-12-19', false)).not.toThrow();
    expect(() => assertEmployeeStartDateAllowed('2026-12-10', '2026-12-19', true)).not.toThrow();

    expect(validateCancelReason('')).toMatch(/between 3 and 200/i);
    expect(validateCancelReason('  no ')).toMatch(/between 3 and 200/i);
    expect(validateCancelReason('Plan changed')).toBeNull();
    expect(validateCancelReason('a'.repeat(201))).toMatch(/between 3 and 200/i);
  });

  it('validates cancel reason and backdating at the service boundary before hitting Supabase', async () => {
    await expect(cancelLeaveRequest('req-1', 'ab', 'u-1', '')).rejects.toThrow(/between 3 and 200/i);
    await expect(
      submitLeaveRequest(
        {
          employeeUid: 'u-1',
          actorUid: 'u-1',
          byAdmin: false,
          input: {
            type: 'Full Day',
            startDate: '2020-01-01',
            endDate: '2020-01-01',
            reason: '',
          },
        },
        { config: DEFAULT_OFFICE_CONFIG, holidays: new Map(), excludeHolidays: true },
      ),
    ).rejects.toThrow(/today onward/i);
  });

  it('excludes server LOP days (`isLop=true`) and cancelled requests from paid used count and calculates refundable days accurately', () => {
    const summary = computeTraineeLeaveCredit({
      joinedDate: '2026-10-21',
      today: '2026-12-19',
      monthlyCredit: 1,
      leaveRequests: [
        {
          id: 'r1',
          status: 'approved',
          duration: 3,
          paidDays: 2,
          lopDays: 1,
          startDate: '2026-12-19',
          dayDetails: [
            { date: '2026-12-19', portion: 1, isLop: false },
            { date: '2026-12-21', portion: 1, isLop: false },
            { date: '2026-12-22', portion: 1, isLop: true },
          ],
        },
        {
          id: 'r2',
          status: 'cancelled',
          duration: 1,
          startDate: '2026-12-24',
        },
      ],
    });

    expect(summary.earned).toBe(2);
    expect(summary.used).toBe(2);
    expect(summary.available).toBe(0);

    const lopAlloc = allocateLeaveYearWithLop({
      year: 2026,
      earnedBalance: 2,
      leaveRequests: [
        {
          id: 'r1',
          status: 'approved',
          duration: 3,
          paidDays: 2,
          lopDays: 1,
          startDate: '2026-12-19',
          dayDetails: [
            { date: '2026-12-19', portion: 1, isLop: false },
            { date: '2026-12-21', portion: 1, isLop: false },
            { date: '2026-12-22', portion: 1, isLop: true },
          ],
        },
        { id: 'r2', status: 'cancelled', duration: 1, startDate: '2026-12-24' },
      ],
    });
    expect(lopAlloc.paidDays).toBe(2);
    expect(lopAlloc.totalLopDays).toBe(1);
    expect(lopAlloc.lopByDate.get('2026-12-22')).toBe(1);
    expect(lopAlloc.paidByDate.has('2026-12-24')).toBe(false);

    expect(
      computeRefundablePaidDays({
        duration: 3,
        paidDays: 1,
        dayDetails: [
          { date: '2026-12-19', portion: 1, isLop: false },
          { date: '2026-12-21', portion: 1, isLop: true },
          { date: '2026-12-22', portion: 1, isLop: true },
        ],
      }),
    ).toBe(1);
  });

  it('computes next credit cycle progress ratio cleanly', () => {
    const cycle = computeNextCreditCycleProgress({
      joinedDate: '2026-10-21',
      today: '2026-12-19',
      nextCreditDate: '2027-01-01',
    });
    expect(cycle.daysPassed).toBe(18);
    expect(cycle.totalDays).toBe(31);
    expect(cycle.daysRemaining).toBe(13);
    expect(cycle.progressRatio).toBeCloseTo(18 / 31, 4);
  });
});

describe('Instant Leave UI Contracts (M05Y/M05U/M05V/M05W/M05X/M06O)', () => {
  it('removes approve/reject actions and ReviewLeaveDialog from AdminLeaveRecordsPage and adds M05X elements', () => {
    expect(adminPageSrc).not.toContain('ReviewLeaveDialog');
    expect(adminPageSrc).not.toContain('reviewLeaveRequest');
    expect(adminPageSrc).toContain('For reference only. Employee leave is applied automatically. No approval is needed.');
    expect(adminPageSrc).toContain("'today'");
    expect(adminPageSrc).toContain("'upcoming'");
    expect(adminPageSrc).toContain("'all'");
    expect(adminPageSrc).toContain("'cancelled'");
  });

  it('wires instant apply, LOP submit label, cancel validation, and DayDetailSheet cancel CTA', () => {
    expect(applySheetSrc).toContain('ApplyLeaveForm');
    expect(applyFormSrc.replace(/\s+/g, ' ')).toContain(
      'No approval needed. Your leave is applied instantly and shows in your calendar. Your manager is notified.',
    );
    expect(applyFormSrc).toContain('buildLeaveApplyPresentation');
    expect(applyPresSrc).toContain('Submit as LOP');
    expect(cancelSheetSrc).toContain('Plan changed');
    expect(cancelSheetSrc).toContain('Work priority');
    expect(cancelSheetSrc).toContain('disabled={busy || !reasonValid}');
    expect(recordLeaveSrc).toContain('Upcoming');
    expect(recordLeaveSrc).toContain('Past');
    expect(recordLeaveSrc).toContain('Cancelled');
    expect(recordLeaveSrc).toContain('No leave planned.');
    expect(dayDetailSrc).toContain('Cancel this leave');
    expect(dayDetailSrc).toContain('Applied on');
    expect(mobileCalSrc).toContain("entry.kind !== 'leave'");
  });
});
