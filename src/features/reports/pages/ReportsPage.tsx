import { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { useTeamAttendance } from '@/features/attendance/hooks/useAttendance';
import { useEmployeeDirectory } from '@/features/employees/hooks/useEmployees';
import { useAllLeave } from '@/features/leave/hooks/useLeave';
import { downloadCsv, toCsv, type CsvColumn } from '@/services/reports/csv';
import { buildMonthlyReport, type EmployeeMonthSummary } from '@/services/reports/monthlyReport';
import type { Attendance } from '@/types';
import { formatDateTime, formatDuration, monthBounds, officeNow } from '@/utils/date';

const SUMMARY_COLUMNS: Column<EmployeeMonthSummary>[] = [
  { key: 'employeeId', header: 'Employee ID', render: (r) => r.employeeId || '—', searchValue: (r) => r.employeeId },
  { key: 'name', header: 'Employee', render: (r) => r.name, searchValue: (r) => r.name },
  { key: 'present', header: 'Present days', render: (r) => r.presentDays },
  { key: 'late', header: 'Late days', render: (r) => r.lateDays },
  { key: 'lateMinutes', header: 'Late minutes', render: (r) => r.lateMinutes },
  { key: 'worked', header: 'Worked', render: (r) => formatDuration(r.workingMinutes) },
  { key: 'leave', header: 'Leave days', render: (r) => r.leaveDays },
];

const SUMMARY_CSV: CsvColumn<EmployeeMonthSummary>[] = [
  { header: 'Employee ID', value: (r) => r.employeeId },
  { header: 'Employee', value: (r) => r.name },
  { header: 'Present days', value: (r) => r.presentDays },
  { header: 'Late days', value: (r) => r.lateDays },
  { header: 'Late minutes', value: (r) => r.lateMinutes },
  { header: 'Working hours', value: (r) => (r.workingMinutes / 60).toFixed(2) },
  { header: 'Leave days', value: (r) => r.leaveDays },
];

export default function ReportsPage() {
  const [month, setMonth] = useState(officeNow);
  const { first, last } = monthBounds(month);
  const attendance = useTeamAttendance(first, last);
  const leave = useAllLeave();
  const directory = useEmployeeDirectory();

  const summary = useMemo(
    () => buildMonthlyReport(directory.data, attendance.data, leave.data, first, last),
    [directory.data, attendance.data, leave.data, first, last],
  );

  const exportSummary = () =>
    downloadCsv(`teamattend-summary-${month.format('YYYY-MM')}.csv`, toCsv(summary, SUMMARY_CSV));

  const exportAttendance = () => {
    const name = (a: Attendance) => directory.byUid.get(a.employeeUid)?.name ?? '';
    const rows = attendance.data.slice().sort((a, b) => a.attendanceDate.localeCompare(b.attendanceDate));
    const columns: CsvColumn<Attendance>[] = [
      { header: 'Date', value: (a) => a.attendanceDate },
      { header: 'Employee ID', value: (a) => a.employeeId },
      { header: 'Employee', value: name },
      { header: 'Clock in', value: (a) => formatDateTime(a.clockInAt) },
      { header: 'Clock out', value: (a) => formatDateTime(a.clockOutAt) },
      { header: 'Status', value: (a) => a.status },
      { header: 'Late minutes', value: (a) => a.lateMinutes },
      { header: 'Working minutes', value: (a) => a.workingMinutes },
    ];
    downloadCsv(`teamattend-attendance-${month.format('YYYY-MM')}.csv`, toCsv(rows, columns));
  };

  return (
    <>
      <PageHeader
        eyebrow="TEAM MANAGEMENT"
        title="Reports"
        description="Monthly attendance and leave totals per employee, exportable as Excel-compatible CSV."
        actions={
          <>
            <MonthPicker month={month} onChange={setMonth} />
            <button className="btn subtle" onClick={exportAttendance} disabled={!attendance.data.length}>
              <Download size={16} /> Attendance CSV
            </button>
            <button className="btn primary" onClick={exportSummary} disabled={!summary.length}>
              <Download size={16} /> Summary CSV
            </button>
          </>
        }
      />
      <DataTable
        rows={summary}
        columns={SUMMARY_COLUMNS}
        rowKey={(r) => r.employeeUid}
        loading={attendance.loading || directory.loading}
        error={attendance.error ?? leave.error ?? directory.error}
        onRetry={() => {
          attendance.retry();
          leave.retry();
          directory.retry();
        }}
        emptyText="No employees or records for this month."
      />
    </>
  );
}
