import { useMemo, useState } from 'react';
import { Download, FileSpreadsheet, FileText } from 'lucide-react';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { useTeamAttendance } from '@/features/attendance/hooks/useAttendance';
import { useEmployeeDirectory } from '@/features/employees/hooks/useEmployees';
import { useAllLeave } from '@/features/leave/hooks/useLeave';
import { useToast } from '@/contexts/toastContext';
import { downloadCsv, toCsv, type CsvColumn } from '@/services/reports/csv';
import type { EmployeeMonthSummary } from '@/services/reports/monthlyReport';
import {
  ATTENDANCE_EXPORT_COLUMNS,
  LEAVE_EXPORT_COLUMNS,
  SUMMARY_EXPORT_COLUMNS,
  computeSummaryRows,
  downloadExcelReport,
  downloadPdfReport,
} from '@/services/supabase/reports.service';
import type { Attendance } from '@/types';
import { formatDateTime, formatDuration, monthBounds, officeNow } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';

type PeriodMode = 'month' | 'year' | 'custom';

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
  const { notify } = useToast();
  const [periodMode, setPeriodMode] = useState<PeriodMode>('month');
  const [month, setMonth] = useState(officeNow);
  const [year, setYear] = useState(() => officeNow().format('YYYY'));
  const [customFrom, setCustomFrom] = useState(() => monthBounds(officeNow()).first);
  const [customTo, setCustomTo] = useState(() => monthBounds(officeNow()).last);
  const [employeeUid, setEmployeeUid] = useState('');
  const [department, setDepartment] = useState('');
  const [attendanceStatus, setAttendanceStatus] = useState('');
  const [leaveStatus, setLeaveStatus] = useState('');
  const [exporting, setExporting] = useState(false);

  const { first, last, periodLabel } = useMemo(() => {
    if (periodMode === 'year') {
      const y = year || officeNow().format('YYYY');
      return { first: `${y}-01-01`, last: `${y}-12-31`, periodLabel: `Year ${y}` };
    }
    if (periodMode === 'custom') {
      const f = customFrom <= customTo ? customFrom : customTo;
      const l = customFrom <= customTo ? customTo : customFrom;
      return { first: f, last: l, periodLabel: `${f} to ${l}` };
    }
    const b = monthBounds(month);
    return { first: b.first, last: b.last, periodLabel: month.format('MMMM YYYY') };
  }, [periodMode, month, year, customFrom, customTo]);

  const attendance = useTeamAttendance(first, last);
  const leave = useAllLeave();
  const directory = useEmployeeDirectory();

  const departments = useMemo(
    () =>
      [...new Set(directory.data.map((u) => u.department?.trim() ?? '').filter(Boolean))].sort((a, b) =>
        a.localeCompare(b),
      ),
    [directory.data],
  );

  const filteredEmployees = useMemo(
    () =>
      directory.data.filter(
        (u) => (!employeeUid || u.uid === employeeUid) && (!department || (u.department ?? '') === department),
      ),
    [directory.data, employeeUid, department],
  );
  const allowedUids = useMemo(() => new Set(filteredEmployees.map((u) => u.uid)), [filteredEmployees]);

  const filteredAttendance = useMemo(
    () =>
      attendance.data
        .filter((a) => allowedUids.has(a.employeeUid) && (!attendanceStatus || a.status === attendanceStatus))
        .sort((a, b) => a.attendanceDate.localeCompare(b.attendanceDate)),
    [attendance.data, allowedUids, attendanceStatus],
  );

  const filteredLeave = useMemo(
    () =>
      leave.data
        .filter(
          (l) =>
            allowedUids.has(l.employeeUid) &&
            l.endDate >= first &&
            l.startDate <= last &&
            (!leaveStatus || l.status === leaveStatus),
        )
        .sort((a, b) => b.startDate.localeCompare(a.startDate)),
    [leave.data, allowedUids, first, last, leaveStatus],
  );

  const summary = useMemo(
    () => computeSummaryRows(filteredEmployees, filteredAttendance, filteredLeave, first, last),
    [filteredEmployees, filteredAttendance, filteredLeave, first, last],
  );

  const nameOf = (uid: string) => directory.byUid.get(uid)?.name ?? 'Unknown';
  const fileSuffix = periodMode === 'month' ? month.format('YYYY-MM') : periodMode === 'year' ? year : `${first}_to_${last}`;

  const runExport = async (fn: () => Promise<void>) => {
    setExporting(true);
    try {
      await fn();
    } catch (e) {
      notify(toErrorMessage(e, 'Export failed.'), 'error');
    } finally {
      setExporting(false);
    }
  };

  const exportSummaryCsv = () =>
    downloadCsv(`teamattend-summary-${fileSuffix}.csv`, toCsv(summary, SUMMARY_CSV));

  const exportAttendanceCsv = () => {
    const columns: CsvColumn<Attendance>[] = [
      { header: 'Date', value: (a) => a.attendanceDate },
      { header: 'Employee ID', value: (a) => a.employeeId },
      { header: 'Employee', value: (a) => nameOf(a.employeeUid) },
      { header: 'Clock in', value: (a) => formatDateTime(a.clockInAt) },
      { header: 'Clock out', value: (a) => formatDateTime(a.clockOutAt) },
      { header: 'Status', value: (a) => a.status },
      { header: 'Late minutes', value: (a) => a.lateMinutes },
      { header: 'Working minutes', value: (a) => a.workingMinutes },
    ];
    downloadCsv(`teamattend-attendance-${fileSuffix}.csv`, toCsv(filteredAttendance, columns));
  };

  return (
    <>
      <PageHeader
        eyebrow="TEAM MANAGEMENT"
        title="Reports & exports"
        description="Organization attendance, leave and monthly summary reports in Excel (.xlsx), PDF (.pdf) and CSV."
        actions={
          <>
            {periodMode === 'month' && <MonthPicker month={month} onChange={setMonth} />}
            <button className="btn subtle" onClick={exportAttendanceCsv} disabled={!filteredAttendance.length || exporting}>
              <Download size={15} /> Attendance CSV
            </button>
            <button className="btn subtle" onClick={exportSummaryCsv} disabled={!summary.length || exporting}>
              <Download size={15} /> Summary CSV
            </button>
          </>
        }
      />
      <div className="filters" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 10 }}>
        <label>
          Period
          <select value={periodMode} onChange={(e) => setPeriodMode(e.target.value as PeriodMode)} aria-label="Period mode">
            <option value="month">Monthly</option>
            <option value="year">Yearly</option>
            <option value="custom">Date range</option>
          </select>
        </label>
        {periodMode === 'year' && (
          <label>
            Year
            <input type="number" min="2020" max="2100" value={year} onChange={(e) => setYear(e.target.value)} style={{ width: 92 }} />
          </label>
        )}
        {periodMode === 'custom' && (
          <>
            <label>
              From
              <input type="date" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} />
            </label>
            <label>
              To
              <input type="date" value={customTo} onChange={(e) => setCustomTo(e.target.value)} />
            </label>
          </>
        )}
        <label>
          Employee
          <select value={employeeUid} onChange={(e) => setEmployeeUid(e.target.value)} aria-label="Employee">
            <option value="">All employees</option>
            {directory.data
              .filter((u) => u.role === 'employee')
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((u) => (
                <option key={u.uid} value={u.uid}>
                  {u.name} ({u.employeeId || 'Pending'})
                </option>
              ))}
          </select>
        </label>
        {departments.length > 0 && (
          <label>
            Department
            <select value={department} onChange={(e) => setDepartment(e.target.value)} aria-label="Department">
              <option value="">All departments</option>
              {departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Attendance status
          <select value={attendanceStatus} onChange={(e) => setAttendanceStatus(e.target.value)} aria-label="Attendance status">
            <option value="">All statuses</option>
            <option value="Present">Present</option>
            <option value="Late">Late</option>
            <option value="Half Day">Half Day</option>
            <option value="Incomplete">Incomplete</option>
            <option value="In Progress">In Progress</option>
          </select>
        </label>
        <label>
          Leave status
          <select value={leaveStatus} onChange={(e) => setLeaveStatus(e.target.value)} aria-label="Leave status">
            <option value="">All statuses</option>
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </label>
      </div>
      <div className="action-row" style={{ marginBottom: 16, flexWrap: 'wrap' }}>
        <button
          className="btn primary"
          disabled={!summary.length || exporting}
          onClick={() =>
            void runExport(() =>
              downloadExcelReport(summary, SUMMARY_EXPORT_COLUMNS, {
                filename: `teamattend-summary-${fileSuffix}.xlsx`,
                sheetName: 'Monthly Summary',
                title: 'TeamAttend Monthly Summary Report',
                subtitle: `${periodLabel} · ${summary.length} employee(s)`,
              }),
            )
          }
        >
          <FileSpreadsheet size={15} /> Summary Excel (.xlsx)
        </button>
        <button
          className="btn ghost"
          disabled={!summary.length || exporting}
          onClick={() =>
            void runExport(() =>
              downloadPdfReport(summary, SUMMARY_EXPORT_COLUMNS, {
                filename: `teamattend-summary-${fileSuffix}.pdf`,
                sheetName: 'Monthly Summary',
                title: 'TeamAttend Monthly Summary Report',
                subtitle: `${periodLabel} · ${summary.length} employee(s)`,
              }),
            )
          }
        >
          <FileText size={15} /> Summary PDF
        </button>
        <button
          className="btn ghost"
          disabled={!filteredAttendance.length || exporting}
          onClick={() =>
            void runExport(() =>
              downloadExcelReport(filteredAttendance, ATTENDANCE_EXPORT_COLUMNS(nameOf), {
                filename: `teamattend-attendance-${fileSuffix}.xlsx`,
                sheetName: 'Attendance',
                title: 'TeamAttend Attendance Report',
                subtitle: `${periodLabel} · ${filteredAttendance.length} record(s)`,
              }),
            )
          }
        >
          <FileSpreadsheet size={15} /> Attendance Excel
        </button>
        <button
          className="btn ghost"
          disabled={!filteredAttendance.length || exporting}
          onClick={() =>
            void runExport(() =>
              downloadPdfReport(filteredAttendance, ATTENDANCE_EXPORT_COLUMNS(nameOf), {
                filename: `teamattend-attendance-${fileSuffix}.pdf`,
                sheetName: 'Attendance',
                title: 'TeamAttend Attendance Report',
                subtitle: `${periodLabel} · ${filteredAttendance.length} record(s)`,
              }),
            )
          }
        >
          <FileText size={15} /> Attendance PDF
        </button>
        <button
          className="btn ghost"
          disabled={!filteredLeave.length || exporting}
          onClick={() =>
            void runExport(() =>
              downloadExcelReport(filteredLeave, LEAVE_EXPORT_COLUMNS(nameOf), {
                filename: `teamattend-leave-${fileSuffix}.xlsx`,
                sheetName: 'Leave Requests',
                title: 'TeamAttend Leave Report',
                subtitle: `${periodLabel} · ${filteredLeave.length} request(s)`,
              }),
            )
          }
        >
          <FileSpreadsheet size={15} /> Leave Excel
        </button>
        <button
          className="btn ghost"
          disabled={!filteredLeave.length || exporting}
          onClick={() =>
            void runExport(() =>
              downloadPdfReport(filteredLeave, LEAVE_EXPORT_COLUMNS(nameOf), {
                filename: `teamattend-leave-${fileSuffix}.pdf`,
                sheetName: 'Leave Requests',
                title: 'TeamAttend Leave Report',
                subtitle: `${periodLabel} · ${filteredLeave.length} request(s)`,
              }),
            )
          }
        >
          <FileText size={15} /> Leave PDF
        </button>
      </div>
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
        emptyText="No employees or records match these filters."
      />
    </>
  );
}
