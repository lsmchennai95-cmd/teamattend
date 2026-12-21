import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ATTENDANCE_LEGEND_ITEMS,
  ATTENDANCE_LEGEND_PRIMARY_COUNT,
  AttendanceCalendarLegend,
} from '@/features/attendance/components/MobileAttendanceCalendar';
import { buildMobileAttendanceMonthMap } from '@/features/attendance/utils/mobileCalendarMap';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { istInstant } from '@/lib/time';

describe('Mobile Attendance calendar redesign and calculations', () => {
  it('builds a 42-cell (6-row) grid with working days, counts, attendance %, and month holidays in IST', () => {
    // December 2026: 31 days total; Sundays on 6, 13, 20, 27 (4 Sundays).
    // Two holidays on weekdays (Dec 3 Thursday Gov, Dec 25 Friday Company) => 31 - 4 - 2 = 25 working days.
    const model = buildMobileAttendanceMonthMap({
      month: '2026-12',
      today: '2026-12-16',
      joiningDate: '2026-12-01',
      attendanceRows: [
        {
          id: 'a1',
          employeeUid: 'u1',
          attendanceDate: '2026-12-01',
          clockInAt: istInstant('2026-12-01', '10:02').toISOString(),
          clockOutAt: istInstant('2026-12-01', '19:05').toISOString(),
          status: 'Present',
          isLate: false,
          lateMinutes: 0,
          workingMinutes: 483,
        },
        {
          id: 'a2',
          employeeUid: 'u1',
          attendanceDate: '2026-12-02',
          clockInAt: istInstant('2026-12-02', '10:35').toISOString(),
          clockOutAt: istInstant('2026-12-02', '19:10').toISOString(),
          status: 'Late',
          isLate: true,
          lateMinutes: 35,
          workingMinutes: 455,
        },
        {
          id: 'a3',
          employeeUid: 'u1',
          attendanceDate: '2026-12-16',
          clockInAt: istInstant('2026-12-16', '09:58').toISOString(),
          clockOutAt: null,
          status: 'Present',
          isLate: false,
          lateMinutes: 0,
          workingMinutes: 0,
        },
      ],
      leaveRows: [
        {
          id: 'l1',
          employeeUid: 'u1',
          startDate: '2026-12-04',
          endDate: '2026-12-04',
          leaveType: 'Full Day',
          duration: 1,
          reason: 'Family event',
          status: 'approved',
          dates: ['2026-12-04'],
        },
        {
          id: 'l2',
          employeeUid: 'u1',
          startDate: '2026-12-05',
          endDate: '2026-12-05',
          leaveType: 'Full Day',
          duration: 1,
          reason: 'Errand',
          status: 'pending',
          dates: ['2026-12-05'],
        },
      ],
      holidayRows: [
        { id: '2026-12-03', date: '2026-12-03', name: 'State Day', type: 'government', active: true },
        { id: '2026-12-25', date: '2026-12-25', name: 'Year-End Break', type: 'company', active: true },
        { id: '2027-01-26', date: '2027-01-26', name: 'Republic Day', type: 'government', active: true },
      ],
      holidaysMap: new Map([
        ['2026-12-03', 'State Day'],
        ['2026-12-25', 'Year-End Break'],
      ]),
      config: DEFAULT_OFFICE_CONFIG,
    });

    // 7 columns x 6 rows = 42 cells
    expect(model.gridCells).toHaveLength(42);
    expect(model.gridCells[0]).toEqual({ dateKey: '2026-11-30', dayNumber: 30, inCurrentMonth: false });
    expect(model.gridCells[32]).toEqual({ dateKey: '2027-01-01', dayNumber: 1, inCurrentMonth: false });
    expect(model.gridCells[41]).toEqual({ dateKey: '2027-01-10', dayNumber: 10, inCurrentMonth: false });

    // Working days exclude 4 Sundays + 2 holidays = 25
    expect(model.workingDays).toBe(25);

    // Worked days: Dec 1 (Present), Dec 2 (Late), Dec 16 (Present, today) => 3 present, 1 late, 1 approved leave
    expect(model.summary.present).toBe(3);
    expect(model.summary.late).toBe(1);
    expect(model.summary.leave).toBe(1);
    // Elapsed working days before today (Dec 16) with neither attendance, holiday, nor approved leave:
    // Dec 5 (pending leave only, counts as absent) + Dec 7..12 (6 days) + Dec 14..15 (2 days) => 9.
    expect(model.byDate.get('2026-12-05')?.dotKind).toBe('pending_leave');
    expect(model.summary.absent).toBe(9);
    expect(model.attendancePct).toBe(Math.round((3 / 25) * 100));

    // Only current month holidays included in monthHolidays
    expect(model.monthHolidays.map((h) => h.date)).toEqual(['2026-12-03', '2026-12-25']);

    // Today entry flags (clocked in without clock-out => 'In Progress', still counts as present)
    const todayCell = model.byDate.get('2026-12-16');
    expect(todayCell?.isToday).toBe(true);
    expect(todayCell?.summaryLabel).toBe('In Progress');
    expect(model.byDate.get('2026-12-01')?.summaryLabel).toBe('Present');
  });

  it('keeps required Attendance UI structure, tokens, accessibility labels, and clean DayDetailSheet', () => {
    const component = readFileSync(
      path.resolve('src/features/attendance/components/MobileAttendanceCalendar.tsx'),
      'utf8',
    );
    const css = readFileSync(path.resolve('src/styles/mobile.css'), 'utf8');
    const detailSheet = readFileSync(path.resolve('src/features/attendance/components/DayDetailSheet.tsx'), 'utf8');

    expect(component).not.toContain('Track your daily attendance');
    expect(component).not.toContain('SlidersHorizontal');
    expect(component).toContain('aria-label="Jump to date"');
    expect(component).toContain('This Month Summary');
    expect(component).toContain('Total Working Days:');
    expect(component).toContain('Upcoming Holidays');
    expect(component).toContain('Present + half day leave');
    expect(component).toContain('Late + half day leave');
    expect(component).toContain('Half day present only');
    expect(css).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))');
    expect(css).not.toContain('38bdf8');
    expect(component).toContain('LOP');
    expect(component).toContain('Holiday');
    expect(component).toContain('Sunday (off)');
    expect(component).toContain('Today (ring)');
    expect(component).toContain('Absent (outlined)');
    expect(component).toContain("if (day.isToday) parts.push('Today');");

    expect(css).toContain('linear-gradient(180deg, #e3f8ec, #c7f0d8)');
    expect(css).toContain('background: #fef9c3;');
    expect(css).toContain('color: #854d0e;');
    expect(css).toContain('linear-gradient(180deg, #f1eefd, #ddd5f8)');
    expect(css).toContain('linear-gradient(180deg, #ffe8ee, #ffcfdb)');
    expect(css).toContain('background: #2ead73;');
    expect(css).toContain('background: #facc15;');
    expect(css).toContain('color: #422006;');
    expect(css).toContain('linear-gradient(135deg, #facc15 50%, #7c5cf0 50%)');
    expect(css).toContain('background: #7c5cf0;');
    expect(css).toContain('background: #dc2626;');
    expect(css).toContain('background: #f9a8d4;');
    expect(css).toContain('background: #f1f2f7;');
    expect(css).toContain('color: #c3c8d6;');
    expect(css).toContain('opacity: 0.22;');
    expect(css).toContain('0 0 0 4px #5b3fd6');
    expect(css).toContain('linear-gradient(135deg, #8f70f4, #5b3fd6)');
    expect(css).toContain('background: #f6f4fc;');

    expect(detailSheet).not.toContain('m-checkin-auto-box');
    expect(detailSheet).not.toContain('You did not check out');
    expect(detailSheet).toContain('Auto check-out');
    expect(detailSheet).toContain('Request correction');
  });

  it('keeps Attendance legend collapsed to 2 items by default, toggles cleanly between 2 and all 15 items in exact order, and meets a11y & token rules', () => {
    expect(ATTENDANCE_LEGEND_PRIMARY_COUNT).toBe(2);
    expect(ATTENDANCE_LEGEND_ITEMS).toEqual([
      { swatchClass: 'sq-present', label: 'Present' },
      { swatchClass: 'sq-late', label: 'Late' },
      { swatchClass: 'sq-leave', label: 'Leave' },
      { swatchClass: 'sq-half-day', label: 'Present + half day leave' },
      { swatchClass: 'sq-late-half-day', label: 'Late + half day leave' },
      { swatchClass: 'sq-half-day-present', label: 'Half day present only' },
      { swatchClass: 'sq-lop', label: 'LOP' },
      { swatchClass: 'sq-holiday', label: 'Holiday' },
      { swatchClass: 'sq-sunday', label: 'Sunday (off)' },
      { swatchClass: 'sq-sandwich-leave', label: 'Sandwich Sunday (leave)' },
      { swatchClass: 'sq-sandwich-lop', label: 'Sandwich Sunday (LOP)' },
      { swatchClass: 'sq-holiday-sandwich-leave', label: 'Holiday sandwich (leave)' },
      { swatchClass: 'sq-holiday-sandwich-lop', label: 'Holiday sandwich (LOP)' },
      { swatchClass: 'sq-today', label: 'Today (ring)' },
      { swatchClass: 'sq-absent', label: 'Absent (outlined)' },
    ]);

    const collapsedHtml = renderToStaticMarkup(createElement(AttendanceCalendarLegend));
    const listIdMatch = collapsedHtml.match(/<div id="([^"]+)" class="m-att-legend-list">/);
    expect(listIdMatch).not.toBeNull();
    const listId = listIdMatch![1];

    // Collapsed by default: primary grid holds only Present and Late, extra region hidden, real button has aria-expanded=false
    const primarySection = collapsedHtml.split('<div class="m-att-legend-collapse')[0];
    expect((primarySection.match(/class="m-att-legend-item"/g) ?? [])).toHaveLength(2);
    expect(primarySection).toContain('Present');
    expect(primarySection).toContain('Late');
    expect(primarySection).not.toContain('Leave');
    expect(collapsedHtml).toContain('class="m-att-legend-collapse " aria-hidden="true"');
    expect(collapsedHtml).toContain(`<button type="button" class="m-att-legend-toggle" aria-expanded="false" aria-controls="${listId}"`);
    expect(collapsedHtml).toContain('See more');
    expect(collapsedHtml).not.toContain('See less');

    // Expanded state: all 15 items visible, aria-expanded=true, button reads See less
    const expandedHtml = renderToStaticMarkup(
      createElement(AttendanceCalendarLegend, { initialExpanded: true }),
    );
    expect((expandedHtml.match(/class="m-att-legend-item"/g) ?? [])).toHaveLength(15);
    expect(expandedHtml).toContain('class="m-att-legend-collapse is-expanded" aria-hidden="false"');
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain('See less');

    const extractedLabels = [...expandedHtml.matchAll(/<i class="m-att-legend-sq [^"]+" aria-hidden="true"><\/i><span>([^<]+)<\/span>/g)].map(
      (m) => m[1],
    );
    expect(extractedLabels).toEqual(ATTENDANCE_LEGEND_ITEMS.map((i) => i.label));

    // CSS tokens, >= 44px button, #5b3fd6 text, focus ring, transition & reduced-motion
    const css = readFileSync(path.resolve('src/styles/mobile.css'), 'utf8');
    expect(css).toMatch(/\.m-att-legend-toggle\s*\{[^}]*min-height:\s*44px;[^}]*color:\s*#5b3fd6;/s);
    expect(css).toMatch(/\.m-att-legend-toggle:focus-visible\s*\{[^}]*outline:\s*2px solid #5b3fd6;/s);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.m-att-legend-collapse,\s*\.m-att-legend-collapse\.is-expanded\s*\{\s*transition:\s*none;\s*\}/s);

    // State must never be persisted (resets collapsed on every visit)
    const calSrc = readFileSync(path.resolve('src/features/attendance/components/MobileAttendanceCalendar.tsx'), 'utf8');
    expect(calSrc).toContain('<AttendanceCalendarLegend />');
    expect(calSrc).not.toContain('localStorage');
    expect(calSrc).not.toContain('sessionStorage');
  });
});
