import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { lateInfo } from '@/lib/attendanceRules';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { istInstant, istIsoTimestamp } from '@/lib/time';
import {
  splitHHmmTo12h,
  to24hHHmm,
  validateEditedAttendanceTime,
} from '@/features/attendance/utils/timeEditValidation';

describe('12-hour <-> 24-hour time stepper conversion', () => {
  it('converts midnight, noon, morning, and afternoon times accurately', () => {
    expect(splitHHmmTo12h('00:05')).toEqual({ hour12: 12, minute: 5, period: 'AM' });
    expect(splitHHmmTo12h('12:00')).toEqual({ hour12: 12, minute: 0, period: 'PM' });
    expect(splitHHmmTo12h('09:58')).toEqual({ hour12: 9, minute: 58, period: 'AM' });
    expect(splitHHmmTo12h('19:15')).toEqual({ hour12: 7, minute: 15, period: 'PM' });

    expect(to24hHHmm(12, 5, 'AM')).toBe('00:05');
    expect(to24hHHmm(12, 0, 'PM')).toBe('12:00');
    expect(to24hHHmm(9, 58, 'AM')).toBe('09:58');
    expect(to24hHHmm(7, 15, 'PM')).toBe('19:15');
  });
});

describe('Edited check-in / check-out client & lateness validation', () => {
  it('rejects future times for both check-in and check-out', () => {
    const nowMs = istInstant('2026-12-16', '14:10').getTime();

    const futureIn = validateEditedAttendanceTime({
      kind: 'check_in',
      dateKey: '2026-12-16',
      pickedHHmm: '14:15',
      initialHHmm: '14:10',
      nowMs,
    });
    expect(futureIn.valid).toBe(false);
    expect(futureIn.error).toBe("Time can't be in the future");
    expect(futureIn.customTime).toBeNull();

    const futureOut = validateEditedAttendanceTime({
      kind: 'check_out',
      dateKey: '2026-12-16',
      pickedHHmm: '14:11',
      initialHHmm: '14:10',
      nowMs,
      clockInMs: istInstant('2026-12-16', '09:58').getTime(),
    });
    expect(futureOut.valid).toBe(false);
    expect(futureOut.error).toBe("Time can't be in the future");
  });

  it('requires check-out time to be strictly after check-in time', () => {
    const nowMs = istInstant('2026-12-16', '18:00').getTime();
    const clockInMs = istInstant('2026-12-16', '09:58').getTime();

    const equalCheckOut = validateEditedAttendanceTime({
      kind: 'check_out',
      dateKey: '2026-12-16',
      pickedHHmm: '09:58',
      initialHHmm: '18:00',
      nowMs,
      clockInMs,
    });
    expect(equalCheckOut.valid).toBe(false);
    expect(equalCheckOut.error).toContain('Must be after your check-in (09:58 AM)');

    const earlierCheckOut = validateEditedAttendanceTime({
      kind: 'check_out',
      dateKey: '2026-12-16',
      pickedHHmm: '09:30',
      initialHHmm: '18:00',
      nowMs,
      clockInMs,
    });
    expect(earlierCheckOut.valid).toBe(false);
  });

  it('sets customTime only when changed and calculates lateness from final check-in time', () => {
    const nowMs = istInstant('2026-12-16', '11:00').getTime();

    const unchanged = validateEditedAttendanceTime({
      kind: 'check_in',
      dateKey: '2026-12-16',
      pickedHHmm: '11:00',
      initialHHmm: '11:00',
      nowMs,
    });
    expect(unchanged.valid).toBe(true);
    expect(unchanged.customTime).toBeNull();
    expect(unchanged.customTimeIso).toBeNull();

    const editedOnTime = validateEditedAttendanceTime({
      kind: 'check_in',
      dateKey: '2026-12-16',
      pickedHHmm: '10:05',
      initialHHmm: '11:00',
      nowMs,
    });
    expect(editedOnTime.valid).toBe(true);
    expect(editedOnTime.customTimeIso).toBe('2026-12-16T10:05:00+05:30');
    expect(istIsoTimestamp('2026-12-16', '10:05')).toBe('2026-12-16T10:05:00+05:30');
    expect(editedOnTime.customTime?.getTime()).toBe(istInstant('2026-12-16', '10:05').getTime());
    expect(lateInfo(editedOnTime.customTime!, DEFAULT_OFFICE_CONFIG.schedule[3]).isLate).toBe(false);

    const editedLate = validateEditedAttendanceTime({
      kind: 'check_in',
      dateKey: '2026-12-16',
      pickedHHmm: '10:25',
      initialHHmm: '11:00',
      nowMs,
    });
    expect(editedLate.valid).toBe(true);
    expect(lateInfo(editedLate.customTime!, DEFAULT_OFFICE_CONFIG.schedule[3])).toEqual({
      isLate: true,
      lateMinutes: 25,
    });
  });
});

describe('Edit time UI, server SQL RPC enforcement, and admin/detail visibility', () => {
  it('implements Edit time pill, TimeStepperEditor, server enforcement, audit logs & Edited badges', () => {
    const editor = readFileSync(
      path.resolve('src/features/attendance/components/TimeStepperEditor.tsx'),
      'utf8',
    );
    const checkIn = readFileSync(
      path.resolve('src/features/attendance/components/CheckInSheet.tsx'),
      'utf8',
    );
    const checkOut = readFileSync(
      path.resolve('src/features/attendance/components/CheckOutSheet.tsx'),
      'utf8',
    );
    const detailSheet = readFileSync(
      path.resolve('src/features/attendance/components/DayDetailSheet.tsx'),
      'utf8',
    );
    const adminPage = readFileSync(
      path.resolve('src/features/attendance/pages/AdminAttendancePage.tsx'),
      'utf8',
    );
    const migration = readFileSync(
      path.resolve('supabase/migrations/202612160002_attendance_time_edits.sql'),
      'utf8',
    );

    expect(editor).toContain('aria-label="Increase hour"');
    expect(editor).toContain('aria-label="Decrease hour"');
    expect(editor).toContain('aria-label="Increase minute"');
    expect(editor).toContain('aria-label="Decrease minute"');
    expect(editor).toContain('inputMode="numeric"');
    expect(editor).not.toContain('Original time');
    expect(editor).not.toContain('Reason');

    expect(checkIn).toContain('Edit time');
    expect(checkIn).toContain('Edit check-in time');
    expect(checkOut).toContain('Edit time');
    expect(checkOut).toContain('Edit check-out time');

    expect(detailSheet).toContain('Edited');
    expect(adminPage).toContain('Edited');
    expect(adminPage).toContain('Original:');

    expect(migration).toContain('check_in_edited BOOLEAN NOT NULL DEFAULT false');
    expect(migration).toContain('check_in_original TIMESTAMPTZ');
    expect(migration).toContain('check_out_edited BOOLEAN NOT NULL DEFAULT false');
    expect(migration).toContain('check_out_original TIMESTAMPTZ');
    expect(migration).toContain('attendance.check_in_time_edited');
    expect(migration).toContain('attendance.check_out_time_edited');
    expect(migration).toContain('REVOKE ALL ON FUNCTION public.clock_in(TIMESTAMPTZ) FROM PUBLIC');
    expect(migration).toContain('REVOKE ALL ON FUNCTION public.clock_out(TIMESTAMPTZ) FROM PUBLIC');
  });

  it('replaces clock_in/clock_out cleanly with single PostgREST signatures, 1m tolerance, IST checks, and schema reload', () => {
    const fixSql = readFileSync(
      path.resolve('supabase/migrations/202612160005_fix_clock_rpc_custom_time.sql'),
      'utf8',
    );
    const serviceSrc = readFileSync(
      path.resolve('src/services/supabase/attendance.service.ts'),
      'utf8',
    );
    const autoCheckoutSql = readFileSync(
      path.resolve('supabase/migrations/202612160001_auto_checkout_and_themes.sql'),
      'utf8',
    );

    expect(fixSql).toContain('DROP FUNCTION IF EXISTS public.clock_in();');
    expect(fixSql).toContain('DROP FUNCTION IF EXISTS public.clock_in(TIMESTAMPTZ);');
    expect(fixSql).toContain('DROP FUNCTION IF EXISTS public.clock_out();');
    expect(fixSql).toContain('DROP FUNCTION IF EXISTS public.clock_out(TIMESTAMPTZ);');
    expect(fixSql).toContain('CREATE OR REPLACE FUNCTION public.clock_in(p_custom_time TIMESTAMPTZ DEFAULT NULL)');
    expect(fixSql).toContain('CREATE OR REPLACE FUNCTION public.clock_out(p_custom_time TIMESTAMPTZ DEFAULT NULL)');
    expect(fixSql).toContain("p_custom_time > (v_now + INTERVAL '1 minute')");
    expect(fixSql).toContain("ABS(EXTRACT(EPOCH FROM (v_now - v_candidate))) > 60");
    expect(fixSql).toContain("(p_custom_time AT TIME ZONE 'Asia/Kolkata')::DATE <> v_today");
    expect(fixSql).toContain('IF v_candidate <= v_existing.clock_in_at THEN');
    expect(fixSql).toContain('You have already clocked in today');
    expect(fixSql).toContain('REVOKE ALL ON FUNCTION public.clock_in(TIMESTAMPTZ) FROM PUBLIC, anon;');
    expect(fixSql).toContain('REVOKE ALL ON FUNCTION public.clock_out(TIMESTAMPTZ) FROM PUBLIC, anon;');
    expect(fixSql).toContain('GRANT EXECUTE ON FUNCTION public.clock_in(TIMESTAMPTZ) TO authenticated;');
    expect(fixSql).toContain('GRANT EXECUTE ON FUNCTION public.clock_out(TIMESTAMPTZ) TO authenticated;');
    expect(fixSql).toContain("NOTIFY pgrst, 'reload schema';");

    expect(serviceSrc).toContain("{ p_custom_time: iso }");
    expect(autoCheckoutSql).toContain('FUNCTION public.run_auto_checkout(');
  });
});
