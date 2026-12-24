import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildMobileAttendanceMonthMap } from '@/features/attendance/utils/mobileCalendarMap';
import {
  buildAttendanceRangeReportData,
  buildAttendanceReportCsv,
  buildReportRangeFilename,
  formatDateRangeLabel,
  resolveReportDateRange,
  validateReportDateRange,
  type AttendanceReportData,
} from '@/features/employees/utils/profileViewModel';
import { DEFAULT_OFFICE_CONFIG } from '@/lib/officeSettings';
import { istInstant, monthOfKey, monthRange } from '@/lib/time';
import { downloadCsv, triggerBlobDownload } from '@/services/reports/csv';
import {
  buildEmployeeAttendancePdfBlob,
  buildEmployeeAttendancePdfDoc,
  downloadEmployeeAttendancePdf,
} from '@/services/reports/employeeAttendancePdf';
import type { WithId } from '@/services/supabase/realtime';
import type { Attendance, DerivedLeaveDay, LeaveRecord } from '@/types';

function makeRangeReport(params: {
  startDate: string;
  endDate: string;
  today: string;
  joiningDate?: string;
  attendanceRows: WithId<Attendance>[];
  leaveRows?: WithId<LeaveRecord>[];
  derivedDays?: WithId<DerivedLeaveDay>[];
  employeeId?: string;
  employeeName?: string;
}): AttendanceReportData {
  const months = monthRange(monthOfKey(params.startDate), monthOfKey(params.endDate));
  const monthModels = months.map((m) =>
    buildMobileAttendanceMonthMap({
      month: m,
      today: params.today,
      joiningDate: params.joiningDate ?? '2025-01-01',
      attendanceRows: params.attendanceRows,
      leaveRows: params.leaveRows ?? [],
      allLeaveRows: params.leaveRows ?? [],
      derivedDays: params.derivedDays ?? [],
      earnedBalance: 2,
      nonCountingLeaveTypeIds: new Set(),
      holidayRows: [],
      holidaysMap: new Map(),
      config: DEFAULT_OFFICE_CONFIG,
    }),
  );

  return buildAttendanceRangeReportData({
    monthModels,
    startDate: params.startDate,
    endDate: params.endDate,
    employeeId: params.employeeId ?? 'TA-0015',
    employeeName: params.employeeName ?? 'Arun Kumar',
    generatedAtLabel: '22 Dec 2026 04:30 PM IST',
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Employee Attendance Report — period resolution & validation', () => {
  it('resolves This month, Last month (including Jan -> Dec year rollover), and Custom range', () => {
    expect(
      resolveReportDateRange({
        mode: 'this_month',
        today: '2026-12-22',
        customStart: '',
        customEnd: '',
      }),
    ).toEqual({ startDate: '2026-12-01', endDate: '2026-12-22' });

    expect(
      resolveReportDateRange({
        mode: 'last_month',
        today: '2026-12-22',
        customStart: '',
        customEnd: '',
      }),
    ).toEqual({ startDate: '2026-11-01', endDate: '2026-11-30' });

    // Year rollover from January 2026 -> December 2025
    expect(
      resolveReportDateRange({
        mode: 'last_month',
        today: '2026-01-15',
        customStart: '',
        customEnd: '',
      }),
    ).toEqual({ startDate: '2025-12-01', endDate: '2025-12-31' });

    expect(
      resolveReportDateRange({
        mode: 'custom',
        today: '2026-12-22',
        customStart: '2026-11-15',
        customEnd: '2026-12-10',
      }),
    ).toEqual({ startDate: '2026-11-15', endDate: '2026-12-10' });
  });

  it('rejects invalid date ranges (start > end, future dates, missing, invalid calendar date, > 12 months)', () => {
    expect(validateReportDateRange('2026-12-01', '2026-12-22', '2026-12-22')).toEqual({ ok: true, error: null });
    expect(validateReportDateRange('2026-12-22', '2026-12-22', '2026-12-22')).toEqual({ ok: true, error: null });

    expect(validateReportDateRange('', '2026-12-22', '2026-12-22').ok).toBe(false);
    expect(validateReportDateRange('2026-12-22', '', '2026-12-22').ok).toBe(false);
    expect(validateReportDateRange('2026-02-30', '2026-03-01', '2026-12-22').ok).toBe(false);
    expect(validateReportDateRange('2026-12-20', '2026-12-10', '2026-12-22').ok).toBe(false);
    expect(validateReportDateRange('2026-12-01', '2026-12-23', '2026-12-22').ok).toBe(false);
    expect(validateReportDateRange('2025-12-01', '2026-12-22', '2026-12-22').ok).toBe(false);
  });

  it('formats sanitised range filenames matching attendance-<id>-<start>-to-<end>', () => {
    expect(buildReportRangeFilename('TA-0015', '2026-12-01', '2026-12-22')).toBe(
      'attendance-TA-0015-2026-12-01-to-2026-12-22',
    );
    expect(buildReportRangeFilename('TA/0015 ..evil!', '2026-12-01', '2026-12-22')).toBe(
      'attendance-TA-0015-evil-2026-12-01-to-2026-12-22',
    );
    expect(formatDateRangeLabel('2026-12-01', '2026-12-22')).toBe('01 Dec 2026 – 22 Dec 2026');
    expect(formatDateRangeLabel('2026-12-22', '2026-12-22')).toBe('22 Dec 2026');
  });
});

describe('Employee Attendance Report — filtering, totals, boundaries & CSV', () => {
  it('filters records strictly to custom range and matches summary totals identically', () => {
    const attendance: WithId<Attendance>[] = [
      {
        id: 'att-nov',
        employeeUid: 'u1',
        attendanceDate: '2026-11-30',
        clockInAt: istInstant('2026-11-30', '09:50'),
        clockOutAt: istInstant('2026-11-30', '19:00'),
        status: 'Present',
        isLate: false,
        lateMinutes: 0,
        workingMinutes: 550,
      },
      {
        id: 'att-1',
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
        id: 'att-2',
        employeeUid: 'u1',
        attendanceDate: '2026-12-02',
        clockInAt: istInstant('2026-12-02', '10:25'),
        clockOutAt: istInstant('2026-12-02', '19:00'),
        status: 'Late',
        isLate: true,
        lateMinutes: 25,
        workingMinutes: 515,
      },
      {
        id: 'att-after',
        employeeUid: 'u1',
        attendanceDate: '2026-12-22',
        clockInAt: istInstant('2026-12-22', '10:00'),
        clockOutAt: istInstant('2026-12-22', '19:00'),
        status: 'Present',
        isLate: false,
        lateMinutes: 0,
        workingMinutes: 540,
      },
    ];

    const report = makeRangeReport({
      startDate: '2026-12-01',
      endDate: '2026-12-04',
      today: '2026-12-22',
      attendanceRows: attendance,
    });

    expect(report.rows.map((r) => r.date)).toEqual([
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
    ]);
    expect(report.filenameBase).toBe('attendance-TA-0015-2026-12-01-to-2026-12-04');
    // Dec 1 Present, Dec 2 Late (present + late), Dec 3 & 4 Absent (working days < today)
    expect(report.totals.presentDays).toBe(2);
    expect(report.totals.lateDays).toBe(1);
    expect(report.totals.absentDays).toBe(2);
    expect(report.totals.totalLateMinutes).toBe(25);
    // Pre-0012 rule while autoHalfDayCutoverDate is NULL: raw elapsed minus 60m break = (545 - 60) + (515 - 60) = 940
    expect(report.totals.totalWorkingMinutes).toBe(
      report.rows.reduce((sum, r) => sum + r.workingMinutes, 0),
    );
    expect(report.totals.totalWorkingMinutes).toBe(485 + 455);

    const csv = buildAttendanceReportCsv(report);
    expect(csv).toContain('"2026-12-01"');
    expect(csv).toContain('"2026-12-02"');
    expect(csv).not.toContain('"2026-11-30"');
    expect(csv).not.toContain('"2026-12-22"');
    expect(csv).toContain('"Totals (01 Dec 2026 – 04 Dec 2026)"');
    expect(csv).toContain('"Present: 2"');
    expect(csv).toContain('"Absent: 2"');
  });

  it('handles month & year boundary ranges (2025-12-29 to 2026-01-03) and sandwich/LOP charges', () => {
    const attendance: WithId<Attendance>[] = [
      {
        id: 'att-dec29',
        employeeUid: 'u1',
        attendanceDate: '2025-12-29',
        clockInAt: istInstant('2025-12-29', '10:00'),
        clockOutAt: istInstant('2025-12-29', '19:00'),
        status: 'Present',
        isLate: false,
        lateMinutes: 0,
        workingMinutes: 540,
      },
      {
        id: 'att-jan02',
        employeeUid: 'u1',
        attendanceDate: '2026-01-02',
        clockInAt: istInstant('2026-01-02', '10:00'),
        clockOutAt: istInstant('2026-01-02', '19:00'),
        status: 'Present',
        isLate: false,
        lateMinutes: 0,
        workingMinutes: 540,
      },
    ];
    const derived: WithId<DerivedLeaveDay>[] = [
      {
        id: 'd-sun',
        employeeId: 'u1',
        employeeUid: 'u1',
        policyVersionId: 'v1',
        chargeDate: '2026-01-04',
        chargeKind: 'sunday_sandwich',
        portion: 1,
        paidPortion: 0,
        lopPortion: 1,
        isLop: true,
        sourceRequestIds: ['l1'],
        sourceAttendanceIds: [],
        reasonCode: 'SUNDAY_SANDWICH',
        reasonText: 'Sunday sandwich',
        monthKey: '2026-01',
        status: 'active',
      },
    ];

    const report = makeRangeReport({
      startDate: '2025-12-29',
      endDate: '2026-01-04',
      today: '2026-01-10',
      attendanceRows: attendance,
      derivedDays: derived,
    });

    expect(report.rows.map((r) => r.date)).toEqual([
      '2025-12-29',
      '2025-12-30',
      '2025-12-31',
      '2026-01-01',
      '2026-01-02',
      '2026-01-03',
      '2026-01-04',
    ]);
    expect(report.totals.presentDays).toBe(2);
    expect(report.totals.sandwichDays).toBe(1);
    expect(report.totals.lopDays).toBe(1);
    expect(report.rows.find((r) => r.date === '2026-01-04')?.sandwich).toContain('Sunday sandwich (LOP)');
  });

  it('escapes commas, quotes, newlines and formula prefixes in CSV exports', () => {
    const trickyReport: AttendanceReportData = {
      monthKey: '2026-12',
      monthLabel: '01 Dec 2026 – 01 Dec 2026',
      startDate: '2026-12-01',
      endDate: '2026-12-01',
      periodLabel: '01 Dec 2026 – 01 Dec 2026',
      employeeId: 'TA-0015',
      employeeName: 'Test, "User"',
      filenameBase: 'attendance-TA-0015-2026-12-01-to-2026-12-01',
      rows: [
        {
          date: '2026-12-01',
          checkIn: '10:00 AM',
          checkOut: '07:00 PM',
          lateMinutes: 0,
          status: 'Present, "on time"\nverified',
          leaveLop: '=1+1',
          sandwich: '—',
          workingMinutes: 540,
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
        totalWorkingMinutes: 540,
      },
    };

    const csv = buildAttendanceReportCsv(trickyReport);
    expect(csv).toContain('"Present, ""on time""\nverified"');
    expect(csv).toContain(`"'=1+1"`);
  });

  it('returns empty rows and zero totals for empty pre-joining date ranges without fabricating records', () => {
    const report = makeRangeReport({
      startDate: '2024-01-01',
      endDate: '2024-01-05',
      today: '2026-12-22',
      joiningDate: '2026-10-21',
      attendanceRows: [],
    });
    expect(report.rows).toEqual([]);
    expect(report.totals).toEqual({
      presentDays: 0,
      lateDays: 0,
      absentDays: 0,
      leaveDays: 0,
      lopDays: 0,
      sandwichDays: 0,
      totalLateMinutes: 0,
      totalWorkingMinutes: 0,
    });
  });
});

describe('Employee Attendance Report — direct PDF Blob download (no window.print)', () => {
  it('generates a valid application/pdf Blob with %PDF- header for empty and multi-page reports', async () => {
    const emptyReport = makeRangeReport({
      startDate: '2024-01-01',
      endDate: '2024-01-05',
      today: '2026-12-22',
      joiningDate: '2026-10-21',
      attendanceRows: [],
    });
    const emptyBlob = buildEmployeeAttendancePdfBlob(emptyReport);
    expect(emptyBlob.type).toBe('application/pdf');
    expect(emptyBlob.size).toBeGreaterThan(1000);
    const emptyHeader = new TextDecoder().decode(new Uint8Array(await emptyBlob.arrayBuffer()).slice(0, 5));
    expect(emptyHeader).toBe('%PDF-');

    const emptyDoc = buildEmployeeAttendancePdfDoc(emptyReport);
    expect(emptyDoc.getNumberOfPages()).toBe(1);

    // 45 rows should paginate across multiple A4 pages cleanly without blank trailing pages
    const manyRows = Array.from({ length: 45 }, (_, i) => ({
      date: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`,
      checkIn: '10:00 AM',
      checkOut: '07:00 PM',
      lateMinutes: i % 5 === 0 ? 15 : 0,
      status: i % 5 === 0 ? 'Late' : 'Present',
      leaveLop: '—',
      sandwich: '—',
      workingMinutes: 540,
    }));
    const multiDoc = buildEmployeeAttendancePdfDoc({
      ...emptyReport,
      startDate: '2026-10-01',
      endDate: '2026-11-15',
      periodLabel: '01 Oct 2026 – 15 Nov 2026',
      rows: manyRows,
      totals: {
        presentDays: 45,
        lateDays: 9,
        absentDays: 0,
        leaveDays: 0,
        lopDays: 0,
        sandwichDays: 0,
        totalLateMinutes: 135,
        totalWorkingMinutes: 45 * 540,
      },
    });
    expect(multiDoc.getNumberOfPages()).toBeGreaterThanOrEqual(2);
  });

  it('downloads PDF via temporary object URL and anchor download attribute without calling window.print()', () => {
    vi.useFakeTimers();
    const printSpy = vi.fn();
    const clickSpy = vi.fn();
    const appendChild = vi.fn();
    const removeChild = vi.fn();
    const createdAnchor: Record<string, unknown> = { style: {}, click: clickSpy };

    const createObjectURL = vi.fn(() => 'blob:mock-pdf-url');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
    vi.stubGlobal('window', {
      print: printSpy,
      setTimeout: globalThis.setTimeout.bind(globalThis),
    });
    vi.stubGlobal('document', {
      createElement: vi.fn(() => createdAnchor),
      body: { appendChild, removeChild },
    });

    const report = makeRangeReport({
      startDate: '2026-12-01',
      endDate: '2026-12-22',
      today: '2026-12-22',
      attendanceRows: [],
      employeeId: 'TA-0015',
    });

    const filename = downloadEmployeeAttendancePdf(report);
    expect(filename).toBe('attendance-TA-0015-2026-12-01-to-2026-12-22.pdf');
    expect(printSpy).not.toHaveBeenCalled();
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const passedBlob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
    expect(passedBlob.type).toBe('application/pdf');
    expect(createdAnchor.download).toBe('attendance-TA-0015-2026-12-01-to-2026-12-22.pdf');
    expect(createdAnchor.href).toBe('blob:mock-pdf-url');
    expect(appendChild).toHaveBeenCalledWith(createdAnchor);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(removeChild).toHaveBeenCalledWith(createdAnchor);

    // Delayed revocation protects Safari/iOS downloads
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1500);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-pdf-url');

    // Also verify shared triggerBlobDownload / downloadCsv work without window.print()
    downloadCsv('attendance-TA-0015-2026-12-01-to-2026-12-22.csv', 'a,b\r\n1,2');
    expect(printSpy).not.toHaveBeenCalled();
    triggerBlobDownload(new Blob(['ok'], { type: 'text/plain' }), 'ok.txt');
    expect(createObjectURL).toHaveBeenCalledTimes(3);
  });

  it('ProfileReportSheet wires Direct download PDF, Custom range, duplicate-click guard, and zero window.print()', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'src/features/employees/components/profile/ProfileReportSheet.tsx'),
      'utf8',
    );
    expect(src).not.toContain('window.print');
    expect(src).not.toContain('ta-pf-print-report');
    expect(src).toContain('Direct download');
    expect(src).toContain('Custom range');
    expect(src).toContain('This month');
    expect(src).toContain('Last month');
    expect(src).toContain('downloadEmployeeAttendancePdf');
    expect(src).toContain('downloadingRef');
    expect(src).toContain('Generating ${format.toUpperCase()}…');
    expect(src).toContain('Download ${format.toUpperCase()}');
  });
});
