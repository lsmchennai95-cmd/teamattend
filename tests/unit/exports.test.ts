import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { buildExcelBuffer, buildPdfDocument } from '@/services/reports/exports';
import {
  ATTENDANCE_EXPORT_COLUMNS,
  LEAVE_EXPORT_COLUMNS,
  SUMMARY_EXPORT_COLUMNS,
} from '@/services/supabase/reports.service';
import type { Attendance, LeaveRecord } from '@/types';

describe('Excel and PDF report generators (Phase 7)', () => {
  it('builds a valid readable Excel (.xlsx) workbook with title, headers, and summary rows', async () => {
    const rows = [
      {
        employeeUid: 'u1',
        employeeId: 'TA-0001',
        name: 'Ananya Sharma',
        presentDays: 20,
        lateDays: 1,
        lateMinutes: 12,
        workingMinutes: 10800,
        leaveDays: 1.5,
      },
    ];

    const buffer = await buildExcelBuffer(rows, SUMMARY_EXPORT_COLUMNS, {
      filename: 'summary.xlsx',
      sheetName: 'Monthly Summary',
      title: 'TeamAttend Monthly Summary Report',
      subtitle: 'December 2026',
    });

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const sheet = wb.getWorksheet('Monthly Summary');
    expect(sheet).toBeDefined();
    expect(sheet?.getRow(1).getCell(1).value).toBe('TeamAttend Monthly Summary Report');
    expect(sheet?.getRow(2).getCell(1).value).toBe('December 2026');
    expect(sheet?.getRow(4).getCell(1).value).toBe('Employee ID');
    expect(sheet?.getRow(4).getCell(2).value).toBe('Employee');
    expect(sheet?.getRow(5).getCell(1).value).toBe('TA-0001');
    expect(sheet?.getRow(5).getCell(2).value).toBe('Ananya Sharma');
    expect(sheet?.getRow(5).getCell(6).value).toBe(180);
    expect(sheet?.getRow(5).getCell(7).value).toBe(1.5);
  });

  it('builds valid Excel exports for personal attendance and leave records', async () => {
    const attendance: Attendance[] = [
      {
        employeeUid: 'u1',
        employeeId: 'TA-0001',
        attendanceDate: '2026-12-10',
        clockInAt: '2026-12-10T04:40:00.000Z',
        clockOutAt: '2026-12-10T13:30:00.000Z',
        lateMinutes: 0,
        isLate: false,
        workingMinutes: 530,
        status: 'Present',
      },
    ];
    const leave: LeaveRecord[] = [
      {
        employeeUid: 'u1',
        leaveType: 'Full Day',
        leaveTypeName: 'Annual Leave',
        startDate: '2026-12-14',
        endDate: '2026-12-14',
        duration: 1,
        reason: 'Family event',
        status: 'approved',
      },
    ];

    const attBuf = await buildExcelBuffer(attendance, ATTENDANCE_EXPORT_COLUMNS(() => 'Ananya Sharma'), {
      filename: 'att.xlsx',
      title: 'Attendance',
    });
    const wbAtt = new ExcelJS.Workbook();
    await wbAtt.xlsx.load(attBuf);
    expect(wbAtt.worksheets[0]?.getRow(4).getCell(3).value).toBe('Ananya Sharma');

    const leaveBuf = await buildExcelBuffer(leave, LEAVE_EXPORT_COLUMNS(), {
      filename: 'leave.xlsx',
      title: 'Leave',
    });
    const wbLeave = new ExcelJS.Workbook();
    await wbLeave.xlsx.load(leaveBuf);
    expect(wbLeave.worksheets[0]?.getRow(4).getCell(3).value).toBe('Annual Leave');
    expect(wbLeave.worksheets[0]?.getRow(4).getCell(6).value).toBe('approved');
  });

  it('generates valid PDF documents with title and table rows', () => {
    const leave: LeaveRecord[] = [
      {
        employeeUid: 'u1',
        leaveType: 'Half Day',
        leaveTypeName: 'Sick Leave',
        startDate: '2026-12-15',
        endDate: '2026-12-15',
        duration: 0.5,
        reason: 'Clinic visit',
        status: 'pending',
      },
    ];

    const doc = buildPdfDocument(leave, LEAVE_EXPORT_COLUMNS(() => 'Rohan Patel'), {
      filename: 'leave.pdf',
      title: 'TeamAttend Leave Report',
      subtitle: 'December 2026',
    });

    const output = doc.output('arraybuffer');
    expect(output.byteLength).toBeGreaterThan(800);
    const header = new TextDecoder().decode(new Uint8Array(output).slice(0, 8));
    expect(header.startsWith('%PDF-')).toBe(true);
  });
});
