import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { computeMonthlyAttendanceSummary } from '@/features/attendance/utils/mobileCalendarMap';
import { ProfileDocumentsSheet } from '@/features/employees/components/profile/ProfileDocumentsSheet';
import { ProfileInstallSheet } from '@/features/employees/components/profile/ProfileInstallSheet';
import {
  buildAttendanceReportCsv,
  buildCompanyRulesItems,
  buildRecentActivity,
  buildWorkWeekDays,
  computeJourneyProgress,
  formatFreeLates,
  getReportPeriodOptions,
  PROFILE_TABS,
  resolveNextProfileTab,
  sanitizeCsvFormulaCell,
  sanitizeReportFilename,
  type AttendanceReportData,
} from '@/features/employees/utils/profileViewModel';
import { DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS } from '@/lib/companyLeavePolicy';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { istInstant } from '@/lib/time';
import { tenure } from '@/lib/traineeLeave';
import type { WithId } from '@/services/supabase/realtime';
import type { Attendance, LeaveRecord } from '@/types';

describe('Employee Profile FINAL — tabs & keyboard navigation', () => {
  it('exposes Overview, Work, Account tabs in order and supports Arrow/Home/End keys', () => {
    expect(PROFILE_TABS.map((t) => t.id)).toEqual(['overview', 'work', 'account']);

    expect(resolveNextProfileTab('overview', 'ArrowRight')).toBe('work');
    expect(resolveNextProfileTab('work', 'ArrowRight')).toBe('account');
    expect(resolveNextProfileTab('account', 'ArrowRight')).toBe('overview');

    expect(resolveNextProfileTab('overview', 'ArrowLeft')).toBe('account');
    expect(resolveNextProfileTab('account', 'ArrowLeft')).toBe('work');
    expect(resolveNextProfileTab('work', 'ArrowLeft')).toBe('overview');

    expect(resolveNextProfileTab('account', 'Home')).toBe('overview');
    expect(resolveNextProfileTab('overview', 'End')).toBe('account');
    expect(resolveNextProfileTab('overview', 'Enter')).toBeNull();
  });
});

describe('Employee Profile FINAL — free lates, present count & journey', () => {
  it('formats free lates text accurately for 0, 1, 2, and 3 lates (allowance 2)', () => {
    expect(formatFreeLates(0, 2)).toMatchObject({
      valueText: '0 of 2',
      statusText: '2 free left',
      tone: 'green',
      remaining: 2,
      isOverLimit: false,
    });
    expect(formatFreeLates(1, 2)).toMatchObject({
      valueText: '1 of 2',
      statusText: '1 free left',
      tone: 'green',
      remaining: 1,
      isOverLimit: false,
    });
    expect(formatFreeLates(2, 2)).toMatchObject({
      valueText: '2 of 2',
      statusText: 'No free left',
      tone: 'amber',
      remaining: 0,
      isOverLimit: false,
    });
    expect(formatFreeLates(3, 2)).toMatchObject({
      valueText: '3 of 2',
      statusText: '1 extra late',
      tone: 'red',
      remaining: 0,
      isOverLimit: true,
    });
  });

  it('reuses existing computeMonthlyAttendanceSummary for present count', () => {
    const att: WithId<Attendance>[] = [
      {
        id: 'a1',
        employeeUid: 'u1',
        attendanceDate: '2026-12-01',
        clockInAt: istInstant('2026-12-01', '09:55'),
        clockOutAt: istInstant('2026-12-01', '19:00'),
        status: 'Present',
        isLate: false,
        lateMinutes: 0,
        workingMinutes: 545,
      },
      {
        id: 'a2',
        employeeUid: 'u1',
        attendanceDate: '2026-12-02',
        clockInAt: istInstant('2026-12-02', '10:25'),
        clockOutAt: istInstant('2026-12-02', '19:00'),
        status: 'Late',
        isLate: true,
        lateMinutes: 25,
        workingMinutes: 515,
      },
    ];

    const summary = computeMonthlyAttendanceSummary({
      month: '2026-12',
      today: '2026-12-22',
      joiningDate: '2026-10-21',
      attendanceRows: att,
      leaveRows: [],
      holidayRows: [],
      holidaysMap: new Map(),
      config: DEFAULT_OFFICE_CONFIG,
    });
    expect(summary.summary.present).toBe(2);
    expect(summary.summary.late).toBe(1);
  });

  it('computes Your journey steps and progress bar from existing tenure()', () => {
    const ten = tenure('2026-10-21', '2026-12-18');
    const journey = computeJourneyProgress(ten);
    expect(journey.joinedLabel).toBe('21 Oct 2026');
    expect(journey.todayLabel).toBe('1 month 27 days');
    expect(journey.nextLabel).toBe('21 Dec 2026');
    expect(journey.daysLeftLabel).toBe('3 days left');
    expect(journey.percent).toBe(90);

    const missing = computeJourneyProgress(tenure('', '2026-12-18'));
    expect(missing.percent).toBe(0);
    expect(missing.joinedLabel).toBe('—');
  });
});

describe('Employee Profile FINAL — recent activity privacy & ordering', () => {
  it('returns last 3 entries newest-first without exposing leave reasons', () => {
    const att: WithId<Attendance>[] = [
      {
        id: 'a1',
        employeeUid: 'u1',
        attendanceDate: '2026-12-18',
        clockInAt: istInstant('2026-12-18', '10:00'),
        status: 'Present',
        isLate: false,
        lateMinutes: 0,
        workingMinutes: 480,
      },
      {
        id: 'a2',
        employeeUid: 'u1',
        attendanceDate: '2026-12-22',
        clockInAt: istInstant('2026-12-22', '10:25'),
        status: 'Late',
        isLate: true,
        lateMinutes: 25,
        workingMinutes: 0,
      },
    ];
    const leaves: WithId<LeaveRecord>[] = [
      {
        id: 'l1',
        employeeUid: 'u1',
        startDate: '2026-12-20',
        endDate: '2026-12-20',
        leaveType: 'Full Day',
        leaveTypeName: 'Casual Leave',
        duration: 1,
        reason: 'PRIVATE_MEDICAL_REASON_MUST_NOT_LEAK',
        status: 'approved',
        createdAt: istInstant('2026-12-19', '12:00'),
      },
      {
        id: 'l2',
        employeeUid: 'u1',
        startDate: '2026-12-21',
        endDate: '2026-12-21',
        leaveType: 'Full Day',
        leaveTypeName: 'Casual Leave',
        duration: 1,
        reason: 'ANOTHER_SECRET_REASON',
        status: 'cancelled',
        cancelledAt: istInstant('2026-12-21', '09:00'),
      },
    ];

    const items = buildRecentActivity({ attendanceRows: att, leaveRows: leaves, limit: 3 });
    expect(items).toHaveLength(3);
    expect(items.map((i) => i.id)).toEqual(['att-a2', 'leave-cancel-l2', 'leave-apply-l1']);
    const serialized = JSON.stringify(items);
    expect(serialized).not.toContain('PRIVATE_MEDICAL_REASON_MUST_NOT_LEAK');
    expect(serialized).not.toContain('ANOTHER_SECRET_REASON');
  });
});

describe('Employee Profile FINAL — Work tab & Company rules', () => {
  it('builds Mon-Sun strip with Saturday 10-3, Sunday Off, and today highlighted', () => {
    const days = buildWorkWeekDays({
      config: DEFAULT_OFFICE_CONFIG,
      saturdayStart: '10:00',
      saturdayEnd: '15:00',
      today: '2026-12-22', // Tuesday
    });
    expect(days.map((d) => d.shortLabel)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(days.find((d) => d.shortLabel === 'Sat')).toMatchObject({ hoursLabel: '10–3', working: true });
    expect(days.find((d) => d.shortLabel === 'Sun')).toMatchObject({ hoursLabel: 'Off', working: false });
    expect(days.find((d) => d.shortLabel === 'Tue')?.isToday).toBe(true);
    expect(days.filter((d) => d.isToday)).toHaveLength(1);
  });

  it('builds v1.0 company rules strictly from existing policy settings', () => {
    const rules = buildCompanyRulesItems(DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS, '1.0');
    const joined = rules.map((r) => `${r.title}: ${r.detail}`).join(' | ');
    expect(joined).toContain('Full day only');
    expect(joined).toContain('Sunday sandwich');
    expect(joined).toContain('Holiday sandwich');
    expect(joined).toContain('1st and 2nd free');
    expect(joined).toContain('half a leave');
    expect(joined).toContain('v1.0');
  });
});

describe('Employee Profile FINAL — report CSV formula protection & filename sanitising', () => {
  it('sanitises filenames to attendance-<TA-id>-<YYYY-MM> with letters, digits, and dashes only', () => {
    expect(sanitizeReportFilename('TA-1042', '2026-12')).toBe('attendance-TA-1042-2026-12');
    expect(sanitizeReportFilename('TA/1042 ../../evil!', '2026-12')).toBe('attendance-TA-1042-evil-2026-12');
    expect(sanitizeReportFilename('', '2026-12')).toBe('attendance-employee-2026-12');
    expect(sanitizeReportFilename('TA-01', '2026/12;rm')).toMatch(/^[A-Za-z0-9-]+$/);
  });

  it('prefixes CSV formula-injection characters (= + - @ tab CR) with a single quote', () => {
    expect(sanitizeCsvFormulaCell('=CMD|"/C calc"!A0')).toBe("'=CMD|\"/C calc\"!A0");
    expect(sanitizeCsvFormulaCell('+1+2')).toBe("'+1+2");
    expect(sanitizeCsvFormulaCell('-100')).toBe("'-100");
    expect(sanitizeCsvFormulaCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(sanitizeCsvFormulaCell('Normal text')).toBe('Normal text');

    const sampleReport: AttendanceReportData = {
      monthKey: '2026-12',
      monthLabel: 'December 2026',
      employeeId: 'TA-1042',
      employeeName: 'Test User',
      filenameBase: 'attendance-TA-1042-2026-12',
      rows: [
        {
          date: '2026-12-01',
          checkIn: '09:55 AM',
          checkOut: '07:00 PM',
          lateMinutes: 0,
          status: '=HYPERLINK("https://evil.example","Present")',
          leaveLop: '—',
          sandwich: '—',
          workingMinutes: 545,
        },
      ],
      totals: {
        presentDays: 1,
        lateDays: 0,
        absentDays: 0,
        leaveDays: 0,
        lopDays: 0,
        sandwichDays: 0,
        totalLateMinutes: 0,
        totalWorkingMinutes: 545,
      },
    };

    const csv = buildAttendanceReportCsv(sampleReport);
    expect(csv).toContain(`"'=HYPERLINK(""https://evil.example"",""Present"")"`);
    expect(csv).toContain('"Totals (December 2026)"');
    expect(getReportPeriodOptions('2026-12-22').map((p) => p.label)).toEqual([
      'This month',
      'Last month',
      'Oct 2026',
    ]);
  });
});

describe('Employee Profile FINAL — documents, install help & hidden items invariants', () => {
  it('renders only Policy v1.0 and empty HR-shared state in My documents', () => {
    const html = renderToStaticMarkup(
      createElement(ProfileDocumentsSheet, {
        open: true,
        onClose: () => {},
        policyVersionLabel: '1.0',
        policyEffectiveFrom: '2026-12-21',
        policySettings: DEFAULT_COMPANY_LEAVE_POLICY_SETTINGS,
      }),
    );
    expect(html).toContain('Leave and Attendance Policy v1.0');
    expect(html).toContain('Documents HR shares with you will show up here.');
    expect(html).not.toContain('Offer letter');
    expect(html).not.toContain('Payslip');
  });

  it('renders iOS install instructions (Share, Add to Home Screen)', () => {
    const html = renderToStaticMarkup(
      createElement(ProfileInstallSheet, {
        open: true,
        onClose: () => {},
        isIos: true,
      }),
    );
    expect(html).toContain('Share');
    expect(html).toContain('Add to Home Screen');
  });

  it('keeps unsupported backend/design items hidden in EmployeeProfileSettingsPage', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'src/features/employees/pages/EmployeeProfileSettingsPage.tsx'),
      'utf8',
    );
    // Strip comments so assertions only check rendered markup/UI strings
    const codeOnly = src
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
      .split(/\r?\n/)
      .filter((line) => !/^\s*\/\//.test(line))
      .join('\n');

    expect(codeOnly).not.toContain('Edit profile');
    expect(codeOnly).not.toContain('App lock');
    expect(codeOnly).not.toContain('This device');
    expect(codeOnly).not.toContain('Help and contact HR');
    expect(codeOnly).not.toContain('Dark mode');
    expect(codeOnly).not.toContain('type="checkbox"');
    expect(codeOnly).not.toContain('Shift clock-in reminders');
    expect(codeOnly).not.toContain('Leave approval updates');
  });
});
