import { useCallback, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, FileText } from 'lucide-react';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Badge } from '@/components/ui/Badge';
import { Tabs } from '@/components/ui/Tabs';
import { useToast } from '@/contexts/toastContext';
import { AttendanceStatusBadge } from '@/features/attendance/components/AttendanceStatusBadge';
import { useTeamAttendance } from '@/features/attendance/hooks/useAttendance';
import { useEmployeeDirectory } from '@/features/employees/hooks/useEmployees';
import { LEAVE_COLUMNS, type LeaveRow } from '@/features/leave/components/leaveColumns';
import { useAllLeave } from '@/features/leave/hooks/useLeave';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { computeAttendanceTiming } from '@/services/attendance/attendanceInsights';
import { downloadCsv, toCsv, type CsvColumn } from '@/services/reports/csv';
import type { EmployeeMonthSummary } from '@/services/reports/monthlyReport';
import type { WithId } from '@/services/supabase/realtime';
import {
  ATTENDANCE_EXPORT_COLUMNS,
  LEAVE_EXPORT_COLUMNS,
  SUMMARY_EXPORT_COLUMNS,
  computeSummaryRows,
  downloadExcelReport,
  downloadPdfReport,
} from '@/services/supabase/reports.service';
import type { Attendance } from '@/types';
import { formatDate, formatDateTime, formatDuration, formatTime, monthBounds, officeNow } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';

type PeriodMode = 'month' | 'year' | 'custom';
type ReportTab = 'summary' | 'daily' | 'late' | 'leave';

type DailyRow = WithId<Attendance> & {
  employeeName: string;
  breakMinutes: number;
  earlyDepartureMinutes: number;
};

type LeaveReportRow = LeaveRow & { employeeName: string };

const REPORT_TABS = [
  { id: 'summary', label: 'Employee summary' },
  { id: 'daily', label: 'Daily attendance' },
  { id: 'late', label: 'Late arrivals' },
  { id: 'leave', label: 'Leave summary' },
];

const SUMMARY_COLUMNS: Column<EmployeeMonthSummary>[] = [
  { key: 'employeeId', header: 'Employee ID', render: (r) => r.employeeId || '—', searchValue: (r) => r.employeeId, sortValue: (r) => r.employeeId },
  { key: 'name', header: 'Employee', render: (r) => r.name, searchValue: (r) => r.name, sortValue: (r) => r.name },
  { key: 'present', header: 'Present days', render: (r) => r.presentDays, sortValue: (r) => r.presentDays },
  { key: 'late', header: 'Late days', render: (r) => r.lateDays, sortValue: (r) => r.lateDays },
  { key: 'lateMinutes', header: 'Late minutes', render: (r) => r.lateMinutes, sortValue: (r) => r.lateMinutes },
  { key: 'worked', header: 'Worked', render: (r) => formatDuration(r.workingMinutes), sortValue: (r) => r.workingMinutes },
  { key: 'leave', header: 'Leave days', render: (r) => r.leaveDays, sortValue: (r) => r.leaveDays },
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
  const { config, holidays } = useOfficeConfig();
  const [tab, setTab] = useState<ReportTab>('summary');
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
  const nameOf = useCallback((uid: string) => directory.byUid.get(uid)?.name ?? 'Unknown', [directory.byUid]);

  const filteredAttendance = useMemo(
    () =>
      attendance.data
        .filter((a) => allowedUids.has(a.employeeUid) && (!attendanceStatus || a.status === attendanceStatus))
        .sort((a, b) => b.attendanceDate.localeCompare(a.attendanceDate)),
    [attendance.data, allowedUids, attendanceStatus],
  );

  const dailyRows = useMemo<DailyRow[]>(
    () =>
      filteredAttendance.map((a) => ({
        ...a,
        employeeName: nameOf(a.employeeUid),
        ...computeAttendanceTiming(a, config, holidays),
      })),
    [filteredAttendance, config, holidays, nameOf],
  );

  const filteredLeave = useMemo<LeaveReportRow[]>(
    () =>
      leave.data
        .filter(
          (l) =>
            allowedUids.has(l.employeeUid) &&
            l.endDate >= first &&
            l.startDate <= last &&
            (!leaveStatus || l.status === leaveStatus),
        )
        .map((l) => ({ ...l, employeeName: nameOf(l.employeeUid) }))
        .sort((a, b) => b.startDate.localeCompare(a.startDate)),
    [leave.data, allowedUids, first, last, leaveStatus, nameOf],
  );

  const summary = useMemo(
    () => computeSummaryRows(filteredEmployees, filteredAttendance, filteredLeave, first, last),
    [filteredEmployees, filteredAttendance, filteredLeave, first, last],
  );

  const lateSummaryRows = useMemo(
    () => summary.filter((s) => s.lateDays > 0).sort((a, b) => b.lateDays - a.lateDays || b.lateMinutes - a.lateMinutes),
    [summary],
  );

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

  const dailyColumns: Column<DailyRow>[] = [
    { key: 'date', header: 'Date', render: (r) => formatDate(r.attendanceDate), searchValue: (r) => r.attendanceDate, sortValue: (r) => r.attendanceDate },
    { key: 'emp', header: 'Employee', render: (r) => r.employeeName, searchValue: (r) => `${r.employeeName} ${r.employeeId ?? ''}`, sortValue: (r) => r.employeeName },
    { key: 'in', header: 'Clock in', render: (r) => formatTime(r.clockInAt) },
    { key: 'out', header: 'Clock out', render: (r) => formatTime(r.clockOutAt) },
    { key: 'break', header: 'Break', render: (r) => (r.breakMinutes > 0 ? `${r.breakMinutes}m` : '—') },
    { key: 'worked', header: 'Worked', render: (r) => formatDuration(r.workingMinutes), sortValue: (r) => r.workingMinutes },
    {
      key: 'timing',
      header: 'Timing',
      render: (r) => (
        <div className="action-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {r.isLate ? <Badge tone="orange">+{r.lateMinutes}m late</Badge> : <Badge tone="green">On time</Badge>}
          {r.earlyDepartureMinutes > 0 && <Badge tone="danger">-{r.earlyDepartureMinutes}m early</Badge>}
        </div>
      ),
    },
    { key: 'status', header: 'Status', render: (r) => <AttendanceStatusBadge status={r.status} />, searchValue: (r) => r.status },
  ];

  const leaveColumns: Column<LeaveReportRow>[] = [
    { key: 'employee', header: 'Employee', render: (r) => r.employeeName, searchValue: (r) => r.employeeName, sortValue: (r) => r.employeeName },
    ...(LEAVE_COLUMNS as Column<LeaveReportRow>[]),
  ];

  const sharedError = attendance.error ?? leave.error ?? directory.error;
  const retryAll = () => {
    attendance.retry();
    leave.retry();
    directory.retry();
  };

  return (
    <>
      <PageHeader
        eyebrow="WORKSPACE"
        title="Reports & exports"
        description="Daily attendance, monthly summaries, employee-wise attendance, late arrivals, and leave reports in Excel (.xlsx), PDF, and CSV."
        actions={
          <>
            {periodMode === 'month' && <MonthPicker month={month} onChange={setMonth} />}
            <button type="button" className="btn subtle" onClick={exportAttendanceCsv} disabled={!filteredAttendance.length || exporting}>
              <Download size={15} aria-hidden="true" /> Attendance CSV
            </button>
            <button type="button" className="btn subtle" onClick={exportSummaryCsv} disabled={!summary.length || exporting}>
              <Download size={15} aria-hidden="true" /> Summary CSV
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
          type="button"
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
          <FileSpreadsheet size={15} aria-hidden="true" /> Summary Excel (.xlsx)
        </button>
        <button
          type="button"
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
          <FileText size={15} aria-hidden="true" /> Summary PDF
        </button>
        <button
          type="button"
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
          <FileSpreadsheet size={15} aria-hidden="true" /> Attendance Excel
        </button>
        <button
          type="button"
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
          <FileText size={15} aria-hidden="true" /> Attendance PDF
        </button>
        <button
          type="button"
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
          <FileSpreadsheet size={15} aria-hidden="true" /> Leave Excel
        </button>
        <button
          type="button"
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
          <FileText size={15} aria-hidden="true" /> Leave PDF
        </button>
      </div>

      <Tabs tabs={REPORT_TABS} active={tab} onChange={(next) => setTab(next as ReportTab)}>
        {tab === 'summary' && (
          <DataTable
            rows={summary}
            columns={SUMMARY_COLUMNS}
            rowKey={(r) => r.employeeUid}
            loading={attendance.loading || directory.loading}
            error={sharedError}
            onRetry={retryAll}
            emptyText="No employees or records match these filters."
          />
        )}
        {tab === 'daily' && (
          <DataTable
            rows={dailyRows}
            columns={dailyColumns}
            rowKey={(r) => r.id}
            loading={attendance.loading || directory.loading}
            error={sharedError}
            onRetry={retryAll}
            emptyText="No daily attendance records match these filters."
          />
        )}
        {tab === 'late' && (
          <DataTable
            rows={lateSummaryRows}
            columns={SUMMARY_COLUMNS}
            rowKey={(r) => r.employeeUid}
            loading={attendance.loading || directory.loading}
            error={sharedError}
            onRetry={retryAll}
            emptyText="No late arrivals recorded in this period."
          />
        )}
        {tab === 'leave' && (
          <DataTable
            rows={filteredLeave}
            columns={leaveColumns}
            rowKey={(r) => r.id}
            loading={leave.loading || directory.loading}
            error={sharedError}
            onRetry={retryAll}
            emptyText="No leave records overlap this period."
          />
        )}
      </Tabs>
    </>
  );
}
