import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildMobileAttendanceDaysList,
  buildMobileAttendanceMonthMap,
  currentWeekBounds,
} from '@/features/attendance/utils/mobileCalendarMap';
import { parseHolidayCsv } from '@/features/calendar/utils/holidayCsv';
import { holidayMap } from '@/lib/normalize';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { istInstant } from '@/lib/time';
import type { WithId } from '@/services/supabase/realtime';
import type { Attendance, Holiday, LeaveRecord } from '@/types';

const migrationSql = readFileSync(
  path.resolve('supabase/migrations/202612160003_holidays_locations_and_approvals.sql'),
  'utf8',
);

describe('Attendance Calendar (Month / Week / Day), Holidays Governance & CSV Import', () => {
  it('excludes pending, rejected, inactive, and optional holidays from mandatory office holidayMap()', () => {
    const map = holidayMap([
      { date: '2027-01-15', name: 'Pongal', category: 'state', isOptional: false, approvalStatus: 'approved', active: true },
      { date: '2027-01-26', name: 'Republic Day', category: 'national', isOptional: false, approvalStatus: 'approved', active: true },
      { date: '2027-03-04', name: 'Draft Festival', category: 'religious', isOptional: false, approvalStatus: 'pending', active: false },
      { date: '2027-04-02', name: 'Rejected Draft', category: 'state', isOptional: false, approvalStatus: 'rejected', active: false },
      { date: '2027-04-14', name: 'Retired Holiday', category: 'company', isOptional: false, approvalStatus: 'approved', active: false },
      { date: '2027-08-19', name: 'Optional Observance', category: 'optional', isOptional: true, approvalStatus: 'approved', active: true },
    ]);

    expect([...map.keys()]).toEqual(['2027-01-15', '2027-01-26']);
  });

  it('supports multi-indicator dates (late + pending leave), optional holidays without blocking working days, and blocks future attendance details', () => {
    const holidayRows: WithId<Holiday>[] = [
      {
        id: 'h-gov',
        date: '2027-01-15',
        name: 'Pongal',
        type: 'government',
        category: 'state',
        state: 'Tamil Nadu',
        isOptional: false,
        approvalStatus: 'approved',
        active: true,
      },
      {
        id: 'h-comp',
        date: '2027-01-20',
        name: 'Foundation Day',
        type: 'company',
        category: 'company',
        state: 'Tamil Nadu',
        isOptional: false,
        approvalStatus: 'approved',
        active: true,
      },
      {
        id: 'h-opt',
        date: '2027-01-22',
        name: 'Festival Optional',
        type: 'optional',
        category: 'optional',
        state: 'Tamil Nadu',
        isOptional: true,
        approvalStatus: 'approved',
        active: true,
      },
      {
        id: 'h-pend',
        date: '2027-01-25',
        name: 'Pending Import',
        type: 'government',
        category: 'state',
        state: 'Tamil Nadu',
        isOptional: false,
        approvalStatus: 'pending',
        active: false,
      },
    ];

    const attendanceRows: WithId<Attendance>[] = [
      {
        id: 'att-1',
        employeeUid: 'u1',
        attendanceDate: '2027-01-04',
        clockInAt: istInstant('2027-01-04', '09:59').toISOString(),
        clockOutAt: istInstant('2027-01-04', '19:02').toISOString(),
        status: 'Present',
        isLate: false,
        lateMinutes: 0,
        workingMinutes: 483,
      },
      {
        id: 'att-2',
        employeeUid: 'u1',
        attendanceDate: '2027-01-05',
        clockInAt: istInstant('2027-01-05', '10:30').toISOString(),
        clockOutAt: istInstant('2027-01-05', '19:00').toISOString(),
        status: 'Late',
        isLate: true,
        lateMinutes: 30,
        workingMinutes: 450,
      },
    ];

    const leaveRows: WithId<LeaveRecord>[] = [
      {
        id: 'lv-pend-same-day',
        employeeUid: 'u1',
        startDate: '2027-01-05',
        endDate: '2027-01-05',
        leaveType: 'Full Day',
        duration: 1,
        reason: 'Pending adjustment',
        status: 'pending',
        dates: ['2027-01-05'],
      },
      {
        id: 'lv-appr',
        employeeUid: 'u1',
        startDate: '2027-01-06',
        endDate: '2027-01-06',
        leaveType: 'Full Day',
        duration: 1,
        reason: 'Personal',
        status: 'approved',
        dates: ['2027-01-06'],
      },
    ];

    const hMap = holidayMap(holidayRows);
    const model = buildMobileAttendanceMonthMap({
      month: '2027-01',
      today: '2027-01-10',
      joiningDate: '2027-01-01',
      attendanceRows,
      leaveRows,
      holidayRows,
      holidaysMap: hMap,
      config: DEFAULT_OFFICE_CONFIG,
    });

    // Jan 2027 has 31 days; Sundays on 3, 10, 17, 24, 31 (5 Sundays); 2 approved mandatory holidays (15, 20).
    // Optional (22) and Pending (25) do NOT reduce working days => 31 - 5 - 2 = 24 working days.
    expect(model.workingDays).toBe(24);

    // Multi-indicator day (late + pending leave on Jan 5)
    const jan5 = model.byDate.get('2027-01-05');
    expect(jan5?.kind).toBe('worked');
    expect(jan5?.indicators).toEqual(['late', 'pending_leave']);

    // Approved leave distinct from holidays
    expect(model.byDate.get('2027-01-06')?.kind).toBe('leave');
    expect(model.byDate.get('2027-01-06')?.dotKind).toBe('approved_leave');

    // Government holiday (Jan 15) -> holiday even though future, opens holiday info
    const jan15 = model.byDate.get('2027-01-15');
    expect(jan15?.kind).toBe('holiday');
    expect(jan15?.holiday?.holidayType).toBe('government');
    expect(jan15?.tint).toBe('pink');

    // Company holiday (Jan 20) -> teal/green + company
    const jan20 = model.byDate.get('2027-01-20');
    expect(jan20?.kind).toBe('holiday');
    expect(jan20?.holiday?.holidayType).toBe('company');
    expect(jan20?.tint).toBe('teal');

    // Optional holiday (Jan 22)
    const jan22 = model.byDate.get('2027-01-22');
    expect(jan22?.kind).toBe('holiday');
    expect(jan22?.holiday?.holidayType).toBe('optional');
    expect(jan22?.holiday?.isOptional).toBe(true);

    // Pending holiday (Jan 25) is hidden from employee view
    const jan25 = model.byDate.get('2027-01-25');
    expect(jan25?.kind).toBe('future');
    expect(jan25?.holiday).toBeUndefined();

    // Future non-holiday date (Jan 12) has no attendance dots and is never absent
    const jan12 = model.byDate.get('2027-01-12');
    expect(jan12?.isFuture).toBe(true);
    expect(jan12?.dotKind).toBeNull();
    expect(jan12?.indicators).toEqual([]);
  });

  it('builds 7-day Week view across month and year boundaries (Dec 2026 -> Jan 2027)', () => {
    const wb = currentWeekBounds('2026-12-31');
    expect(wb.startKey).toBe('2026-12-28');
    expect(wb.endKey).toBe('2027-01-03');
    expect(wb.keys).toHaveLength(7);

    const days = buildMobileAttendanceDaysList({
      dates: wb.keys,
      today: '2026-12-31',
      joiningDate: '2026-12-01',
      attendanceRows: [
        {
          id: 'a-dec28',
          employeeUid: 'u1',
          attendanceDate: '2026-12-28',
          clockInAt: istInstant('2026-12-28', '10:00').toISOString(),
          clockOutAt: istInstant('2026-12-28', '19:00').toISOString(),
          status: 'Present',
          isLate: false,
          lateMinutes: 0,
          workingMinutes: 480,
        },
      ],
      leaveRows: [],
      holidayRows: [
        {
          id: 'h-ny',
          date: '2027-01-01',
          name: "New Year's Day",
          type: 'government',
          category: 'national',
          state: 'Tamil Nadu',
          approvalStatus: 'approved',
          active: true,
        },
      ],
      holidaysMap: new Map([['2027-01-01', "New Year's Day"]]),
      config: DEFAULT_OFFICE_CONFIG,
    });

    expect(days).toHaveLength(7);
    expect(days[0]?.dotKind).toBe('present'); // Dec 28
    expect(days[4]?.kind).toBe('holiday'); // Jan 1 across year boundary
    expect(days[6]?.isSunday).toBe(true); // Jan 3 Sunday weekly off
  });

  it('parses official Tamil Nadu holiday CSV notifications cleanly without hardcoding dates', () => {
    const csv = [
      'date,name,category,state,description,is_optional,locations',
      '2027-01-15,Pongal,state,Tamil Nadu,Harvest Festival,false,CHN-HQ',
      '14/04/2027,Tamil New Year,state,Tamil Nadu,New Year,false,',
      '2027-08-15,"Independence Day, National",national,All India,National Holiday,false,',
      'bad-date,Broken Row,state,Tamil Nadu,,false,',
      '2027-01-15,Pongal,state,Tamil Nadu,Duplicate,false,',
    ].join('\n');

    const result = parseHolidayCsv(csv, {
      state: 'Tamil Nadu',
      sourceNotification: 'TN Govt. G.O. Ms. No. 999',
    });

    expect(result.rows).toHaveLength(3);
    expect(result.rows[0]).toMatchObject({
      holiday_date: '2027-01-15',
      name: 'Pongal',
      category: 'state',
      state: 'Tamil Nadu',
      is_optional: false,
      source_notification: 'TN Govt. G.O. Ms. No. 999',
      applicable_locations: ['CHN-HQ'],
    });
    expect(result.rows[1].holiday_date).toBe('2027-04-14');
    expect(result.rows[2].name).toBe('Independence Day, National');
    expect(result.errors).toHaveLength(2);
  });

  it('enforces RLS (employees see approved+active only; Super Admin imports, approves, rejects & configures locations)', () => {
    expect(migrationSql).toContain('CREATE TABLE IF NOT EXISTS public.office_locations');
    expect(migrationSql).toContain('UNIQUE (holiday_date, name, state)');
    expect(migrationSql).toContain('idx_holidays_date');
    expect(migrationSql).toContain('idx_holidays_year');
    expect(migrationSql).toContain('idx_holidays_state');
    expect(migrationSql).toContain('idx_holidays_approval_status');

    // Employee SELECT restricted strictly to approved and active holidays
    expect(migrationSql).toContain(
      "(public.is_active_employee() AND is_active = true AND approval_status = 'approved')",
    );
    // Super Admin exclusive mutations
    expect(migrationSql).toContain('WITH CHECK (public.is_super_admin())');
    expect(migrationSql).toContain('CREATE OR REPLACE FUNCTION public.import_holidays_batch(');
    expect(migrationSql).toContain("'pending'");
    expect(migrationSql).toContain('CREATE OR REPLACE FUNCTION public.review_holiday_approval(');
    expect(migrationSql).toContain('CREATE OR REPLACE FUNCTION public.save_office_location(');
    expect(migrationSql).toContain('AND h.approval_status = \'approved\'');
    expect(migrationSql).toContain('AND h.is_optional = false');
  });
});
