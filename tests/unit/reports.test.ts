import { describe, expect, it } from 'vitest';
import { toCsv } from '@/services/reports/csv';
import { buildMonthlyReport } from '@/services/reports/monthlyReport';
import type { Attendance, LeaveRecord } from '@/types';

describe('CSV export', () => {
  const columns = [
    { header: 'Name', value: (r: { name: string; n?: number }) => r.name },
    { header: 'N', value: (r: { name: string; n?: number }) => r.n },
  ];
  it('quotes every cell and uses CRLF line endings', () =>
    expect(toCsv([{ name: 'Asha', n: 2 }], columns)).toBe('"Name","N"\r\n"Asha","2"'));
  it('escapes embedded quotes, commas and newlines', () =>
    expect(toCsv([{ name: 'A "B", C\nD' }], columns)).toBe('"Name","N"\r\n"A ""B"", C\nD",""'));
});

describe('monthly report', () => {
  const employees = [
    { uid: 'u1', employeeId: 'E1', name: 'Asha', role: 'employee' as const },
    { uid: 'u2', employeeId: 'E2', name: 'Bala', role: 'employee' as const },
    { uid: 'a1', employeeId: 'A1', name: 'Admin', role: 'admin' as const },
  ];
  const att = (employeeUid: string, attendanceDate: string, isLate: boolean, lateMinutes = 0): Attendance => ({
    employeeUid,
    attendanceDate,
    status: isLate ? 'Late' : 'Present',
    isLate,
    lateMinutes,
    workingMinutes: 480,
  });
  const leave: LeaveRecord[] = [
    {
      employeeUid: 'u2',
      startDate: '2026-12-10',
      endDate: '2026-12-11',
      leaveType: 'Multiple Days',
      duration: 2,
      reason: '',
      status: 'recorded',
    },
  ];
  const report = buildMonthlyReport(
    employees,
    [att('u1', '2026-12-01', false), att('u1', '2026-12-02', true, 10)],
    leave,
    '2026-12-01',
    '2026-12-31',
  );

  it('lists employees (not admins) even without records', () =>
    expect(report.map((r) => r.name)).toEqual(['Asha', 'Bala']));
  it('aggregates present, late and working time', () =>
    expect(report[0]).toMatchObject({
      presentDays: 2,
      lateDays: 1,
      lateMinutes: 10,
      workingMinutes: 960,
      leaveDays: 0,
    }));
  it('counts leave days within the month', () => expect(report[1].leaveDays).toBe(2));
});
