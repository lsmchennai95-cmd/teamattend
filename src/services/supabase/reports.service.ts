import type { ExportColumn, ExportMeta } from '@/services/reports/exports';
import { buildMonthlyReport, type EmployeeMonthSummary } from '@/services/reports/monthlyReport';
import type { Attendance, LeaveRecord, UserProfile } from '@/types';
import { formatDate, formatDateTime, formatDuration } from '@/utils/date';

export const ATTENDANCE_EXPORT_COLUMNS = (nameOf: (uid: string) => string): ExportColumn<Attendance>[] => [
  { header: 'Date', value: (a) => a.attendanceDate, width: 14 },
  { header: 'Employee ID', value: (a) => a.employeeId ?? '—', width: 14 },
  { header: 'Employee', value: (a) => nameOf(a.employeeUid), width: 24 },
  { header: 'Clock In', value: (a) => formatDateTime(a.clockInAt), width: 22 },
  { header: 'Clock Out', value: (a) => formatDateTime(a.clockOutAt), width: 22 },
  {
    header: 'Check-out Source',
    value: (a) => (a.autoCheckedOut || a.checkOutSource === 'auto' ? 'Auto' : a.checkOutSource === 'admin' ? 'Admin' : 'Manual'),
    width: 16,
  },
  { header: 'Worked', value: (a) => formatDuration(a.workingMinutes), width: 12 },
  { header: 'Late (min)', value: (a) => a.lateMinutes, width: 12 },
  { header: 'Status', value: (a) => a.status, width: 14 },
];

export const LEAVE_EXPORT_COLUMNS = (nameOf?: (uid: string) => string): ExportColumn<LeaveRecord>[] => [
  ...(nameOf ? [{ header: 'Employee', value: (r: LeaveRecord) => nameOf(r.employeeUid), width: 22 }] : []),
  { header: 'Start Date', value: (r) => formatDate(r.startDate, 'YYYY-MM-DD'), width: 14 },
  { header: 'End Date', value: (r) => formatDate(r.endDate, 'YYYY-MM-DD'), width: 14 },
  { header: 'Leave Type', value: (r) => r.leaveTypeName ?? r.leaveType, width: 18 },
  { header: 'Mode', value: (r) => r.leaveType, width: 16 },
  { header: 'Days', value: (r) => r.duration, width: 10 },
  { header: 'Status', value: (r) => r.status, width: 14 },
  { header: 'Reason', value: (r) => r.reason || '—', width: 28 },
];

export const SUMMARY_EXPORT_COLUMNS: ExportColumn<EmployeeMonthSummary>[] = [
  { header: 'Employee ID', value: (r) => r.employeeId || '—', width: 14 },
  { header: 'Employee', value: (r) => r.name, width: 24 },
  { header: 'Present Days', value: (r) => r.presentDays, width: 14 },
  { header: 'Late Days', value: (r) => r.lateDays, width: 12 },
  { header: 'Late Minutes', value: (r) => r.lateMinutes, width: 14 },
  { header: 'Working Hours', value: (r) => Number((r.workingMinutes / 60).toFixed(2)), width: 16 },
  { header: 'Leave Days', value: (r) => r.leaveDays, width: 14 },
];

export function computeSummaryRows(
  employees: UserProfile[],
  attendance: Attendance[],
  leave: LeaveRecord[],
  first: string,
  last: string,
): EmployeeMonthSummary[] {
  return buildMonthlyReport(employees, attendance, leave, first, last);
}

/** Lazy-loads ExcelJS only when a user clicks an Excel export button. */
export async function downloadExcelReport<T>(rows: T[], columns: ExportColumn<T>[], meta: ExportMeta): Promise<void> {
  const { exportToExcel } = await import('@/services/reports/exports');
  await exportToExcel(rows, columns, meta);
}

/** Lazy-loads jsPDF only when a user clicks a PDF export button. */
export async function downloadPdfReport<T>(rows: T[], columns: ExportColumn<T>[], meta: ExportMeta): Promise<void> {
  const { exportToPdf } = await import('@/services/reports/exports');
  exportToPdf(rows, columns, meta);
}

/** Lazy-loads CSV formatter without loading heavy Excel/PDF bundles. */
export async function downloadCsvReport<T>(rows: T[], columns: ExportColumn<T>[], filename: string): Promise<void> {
  const { exportToCsv } = await import('@/services/reports/exports');
  exportToCsv(rows, columns, filename);
}
