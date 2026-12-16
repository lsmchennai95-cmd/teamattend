import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildMobileAttendanceDaysList,
  buildMobileAttendanceMonthMap,
  buildMonthTamilBanner,
  currentWeekBounds,
} from '@/features/attendance/utils/mobileCalendarMap';
import { parseTamilCalendarCsv } from '@/features/calendar/utils/holidayCsv';
import { holidayMap } from '@/lib/normalize';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { istInstant } from '@/lib/time';
import type { WithId } from '@/services/supabase/realtime';
import type { Holiday, TamilCalendarDay } from '@/types';

const tnMigrationSql = readFileSync(
  path.resolve('supabase/migrations/202612160004_tn_holidays_and_tamil_calendar.sql'),
  'utf8',
);

const TN_JAN_2027_APPROVED: WithId<Holiday>[] = [
  { id: 'h1', date: '2027-01-01', name: "New Year's Day", category: 'state', state: 'Tamil Nadu', type: 'public', approvalStatus: 'approved', active: true },
  { id: 'h2', date: '2027-01-15', name: 'Pongal', nameTa: 'பொங்கல்', category: 'state', state: 'Tamil Nadu', type: 'public', approvalStatus: 'approved', active: true },
  { id: 'h3', date: '2027-01-16', name: 'Thiruvalluvar Day', nameTa: 'திருவள்ளுவர் தினம்', category: 'state', state: 'Tamil Nadu', type: 'public', approvalStatus: 'approved', active: true },
  { id: 'h4', date: '2027-01-17', name: 'Uzhavar Thirunal', nameTa: 'உழவர் திருநாள்', category: 'state', state: 'Tamil Nadu', type: 'public', approvalStatus: 'approved', active: true },
  { id: 'h5', date: '2027-01-22', name: 'Thai Poosam', nameTa: 'தைப்பூசம்', category: 'state', state: 'Tamil Nadu', type: 'public', approvalStatus: 'approved', active: true },
  { id: 'h6', date: '2027-01-26', name: 'Republic Day', category: 'national', state: 'Tamil Nadu', type: 'public', approvalStatus: 'approved', active: true },
  { id: 'h7-pending', date: '2027-01-28', name: 'Draft Pending Holiday', category: 'state', state: 'Tamil Nadu', type: 'public', approvalStatus: 'pending', active: false },
];

describe('Tamil Nadu Government Holidays (G.O. Ms. No. 613) & Official Tamil Calendar', () => {
  it('shows Jan 1, 15, 16, 17 (Sunday), 22 and 26 as holidays, keeps Sunday deduction single, and hides pending rows', () => {
    const hMap = holidayMap(TN_JAN_2027_APPROVED);
    const model = buildMobileAttendanceMonthMap({
      month: '2027-01',
      today: '2027-01-20',
      joiningDate: '2026-12-01',
      attendanceRows: [
        // Employee logged attendance on Pongal -> both holiday AND real attendance indicators must remain!
        {
          id: 'att-pongal',
          employeeUid: 'u1',
          attendanceDate: '2027-01-15',
          clockInAt: istInstant('2027-01-15', '10:00').toISOString(),
          clockOutAt: istInstant('2027-01-15', '14:00').toISOString(),
          status: 'Present',
          isLate: false,
          lateMinutes: 0,
          workingMinutes: 240,
        },
      ],
      leaveRows: [],
      holidayRows: TN_JAN_2027_APPROVED,
      holidaysMap: hMap,
      config: DEFAULT_OFFICE_CONFIG,
    });

    for (const d of ['2027-01-01', '2027-01-15', '2027-01-16', '2027-01-17', '2027-01-22', '2027-01-26']) {
      expect(model.byDate.get(d)?.kind).toBe('holiday');
    }

    // 2027-01-17 (Uzhavar Thirunal) is a Sunday AND a holiday:
    // Still displayed as holiday, and Jan 2027 has 31 days - 5 Sundays - 5 weekday holidays = 21 working days (not 20).
    expect(model.byDate.get('2027-01-17')?.isSunday).toBe(true);
    expect(model.byDate.get('2027-01-17')?.kind).toBe('holiday');
    expect(model.workingDays).toBe(21);

    // Real attendance on a holiday preserves both attendance and holiday indicators
    const pongal = model.byDate.get('2027-01-15');
    expect(pongal?.kind).toBe('holiday');
    expect(pongal?.attendance).toBeDefined();
    expect(pongal?.indicators).toEqual(['gov_holiday', 'present']);
    expect(pongal?.holiday?.nameTa).toBe('பொங்கல்');

    // Pending holiday on Jan 28 must remain invisible to employees
    expect(model.byDate.get('2027-01-28')?.holiday).toBeUndefined();
    expect(model.monthHolidays.some((h) => h.date === '2027-01-28')).toBe(false);
  });

  it('counts 1 holiday in the Week view containing 22 Jan 2027 (Thai Poosam)', () => {
    const wb = currentWeekBounds('2027-01-22');
    expect(wb.startKey).toBe('2027-01-18');
    expect(wb.endKey).toBe('2027-01-24');

    const weekDays = buildMobileAttendanceDaysList({
      dates: wb.keys,
      today: '2027-01-20',
      joiningDate: '2026-12-01',
      attendanceRows: [],
      leaveRows: [],
      holidayRows: TN_JAN_2027_APPROVED,
      holidaysMap: holidayMap(TN_JAN_2027_APPROVED),
      config: DEFAULT_OFFICE_CONFIG,
    });

    const holidayCount = weekDays.filter((d) => d.kind === 'holiday').length;
    expect(holidayCount).toBe(1);
    expect(weekDays.find((d) => d.dateKey === '2027-01-22')?.holiday?.name).toBe('Thai Poosam');
  });

  it('builds Jan 2027 Tamil month banner ("தமிழ் · மார்கழி → தை" / "Thai 1 · Jan 15") and omits missing months cleanly', () => {
    const tamilMap = new Map<string, TamilCalendarDay>([
      [
        '2027-01-01',
        { date: '2027-01-01', tamilMonth: 'Margazhi', tamilMonthTa: 'மார்கழி', tamilDay: 17, active: true, approvalStatus: 'approved' },
      ],
      [
        '2027-01-14',
        { date: '2027-01-14', tamilMonth: 'Margazhi', tamilMonthTa: 'மார்கழி', tamilDay: 30, active: true, approvalStatus: 'approved' },
      ],
      [
        '2027-01-15',
        { date: '2027-01-15', tamilMonth: 'Thai', tamilMonthTa: 'தை', tamilDay: 1, active: true, approvalStatus: 'approved' },
      ],
    ]);

    const janBanner = buildMonthTamilBanner('2027-01', tamilMap);
    expect(janBanner).toEqual({
      leftLabel: 'தமிழ் · மார்கழி → தை',
      rightLabel: 'Thai 1 · Jan 15',
    });

    // Missing month returns null (hidden cleanly, zero placeholders)
    expect(buildMonthTamilBanner('2027-06', tamilMap)).toBeNull();
  });

  it('parses Panchangam Tamil calendar CSV cleanly', () => {
    const parsed = parseTamilCalendarCsv(
      'date,tamil_month,tamil_month_ta,tamil_day,tamil_year_name\n2027-01-15,Thai,தை,1,Parabhava\nbad-date,Thai,தை,1',
    );
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toEqual({
      date: '2027-01-15',
      tamil_month: 'Thai',
      tamil_month_ta: 'தை',
      tamil_day: 1,
      tamil_year_name: 'Parabhava',
      tithi: undefined,
    });
    expect(parsed.errors).toHaveLength(1);
  });

  it('enforces TN migration schema, RLS isolation, Super Admin Approve All, bank_only behavior, and Noto Sans Tamil font', () => {
    // Seeds as pending and creates tamil_calendar_days
    expect(tnMigrationSql).toContain('CREATE TABLE IF NOT EXISTS public.tamil_calendar_days');
    expect(tnMigrationSql).toContain("DATE '2026-12-01', DATE '2027-01-31'");
    expect(tnMigrationSql).toContain('Pongal');
    expect(tnMigrationSql).toContain('பொங்கல்');
    expect(tnMigrationSql).toContain("'bank_only'");
    expect(tnMigrationSql).toContain("'pending'");
    expect(tnMigrationSql).toContain('ON CONFLICT (holiday_date, name, state) DO NOTHING');

    // RLS: employees & admins SELECT only approved & active; only Super Admin mutates
    expect(tnMigrationSql).toContain(
      "(approval_status = 'approved' AND is_active = true AND (public.is_active_employee() OR public.is_admin()))",
    );
    expect(tnMigrationSql).toContain('OR public.is_super_admin()');
    expect(tnMigrationSql).toContain('FUNCTION public.approve_all_pending_holidays(');
    expect(tnMigrationSql).toContain('IF NOT public.is_super_admin()');

    // UI wiring checks: Noto Sans Tamil, month/year caching, offline/error retry
    const html = readFileSync(path.resolve('index.html'), 'utf8');
    const cacheHook = readFileSync(
      path.resolve('src/features/attendance/hooks/useAttendanceCalendarData.ts'),
      'utf8',
    );
    const calComp = readFileSync(
      path.resolve('src/features/attendance/components/MobileAttendanceCalendar.tsx'),
      'utf8',
    );
    const upcomingComp = readFileSync(
      path.resolve('src/features/attendance/components/MobileUpcomingHolidaysView.tsx'),
      'utf8',
    );
    expect(html).toContain('Noto+Sans+Tamil');
    expect(cacheHook).toContain('attendanceCacheRef');
    expect(cacheHook).toContain('holidayCacheRef');
    expect(cacheHook).toContain('tamilCacheRef');
    expect(calComp).toContain('InlineError');
    expect(calComp).toContain('onRetry');
    expect(upcomingComp).toContain('Based on Tamil Nadu G.O. (Ms.) No. 613 (2027)');
  });
});
