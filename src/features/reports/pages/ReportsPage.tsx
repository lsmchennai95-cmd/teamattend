import { useCallback, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, FileSpreadsheet, FileText } from 'lucide-react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { ListRow, PageHeader as MobilePageHeader, StatTile, StatusChip } from '@/components/mobile';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Tabs } from '@/components/ui/Tabs';
import { useIsMobile } from '@/hooks/useIsMobile';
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
  const isMobile = useIsMobile();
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
        .filter(
          (a) =>
            allowedUids.has(a.employeeUid) &&
            (!attendanceStatus ||
              (attendanceStatus === '__auto__'
                ? Boolean(a.autoCheckedOut || a.checkOutSource === 'auto')
                : a.status === attendanceStatus)),
        )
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
      {
        header: 'Check-out source',
        value: (a) => (a.autoCheckedOut || a.checkOutSource === 'auto' ? 'Auto' : a.checkOutSource === 'admin' ? 'Admin' : 'Manual'),
      },
      { header: 'Status', value: (a) => a.status },
      { header: 'Late minutes', value: (a) => a.lateMinutes },
      { header: 'Working minutes', value: (a) => a.workingMinutes },
    ];
    downloadCsv(`teamattend-attendance-${fileSuffix}.csv`, toCsv(filteredAttendance, columns));
  };

  const dailyColumns: Column<DailyRow>[] = [
    { key: 'date', header: 'Date', render: (r) => formatDate(r.attendanceDate), searchValue: (r) => r.attendanceDate, sortValue: (r) => r.attendanceDate },
    { key: 'emp', header: 'Employee', render: (r) => r.employeeName, searchValue: (r) => `${r.employeeName} ${r.employeeId ?? ''}`, sortValue: (r) => r.employeeName },
    {
      key: 'in',
      header: 'Clock in',
      render: (r) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span>{formatTime(r.clockInAt)}</span>
          {r.checkInEdited && <Badge tone="purple">Edited</Badge>}
          {r.checkInEdited && r.checkInOriginal && (
            <span className="table-note">Original: {formatTime(r.checkInOriginal)}</span>
          )}
        </span>
      ),
    },
    {
      key: 'out',
      header: 'Clock out',
      render: (r) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span>{formatTime(r.clockOutAt)}</span>
          {r.checkOutEdited && <Badge tone="purple">Edited</Badge>}
          {r.checkOutEdited && r.checkOutOriginal && (
            <span className="table-note">Original: {formatTime(r.checkOutOriginal)}</span>
          )}
          {(r.autoCheckedOut || r.checkOutSource === 'auto') && <Badge tone="orange">Auto</Badge>}
        </span>
      ),
    },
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

  if (isMobile) {
    const presentTotal = summary.reduce((s, r) => s + r.presentDays, 0);
    const lateTotal = summary.reduce((s, r) => s + r.lateDays, 0);
    const leaveTotal = summary.reduce((s, r) => s + r.leaveDays, 0);
    const totalWorkedDays = summary.reduce((s, r) => s + r.presentDays + r.leaveDays, 0);
    const rate = totalWorkedDays > 0 ? Math.round((presentTotal / totalWorkedDays) * 100) : 0;

    const trendData = (() => {
      const byDate = new Map<string, number>();
      for (const a of filteredAttendance) {
        byDate.set(a.attendanceDate, (byDate.get(a.attendanceDate) ?? 0) + 1);
      }
      return [...byDate.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, count]) => ({ day: date.slice(8), count }));
    })();

    const lowestAttendance = summary
      .slice()
      .sort((a, b) => a.presentDays - b.presentDays || b.lateDays - a.lateDays)
      .slice(0, 6);

    return (
      <div className="m-stack">
        <MobilePageHeader title="Reports" subtitle="Attendance & leave analytics" />

        <div className="m-month-switcher">
          <button
            type="button"
            className="m-icon-pill"
            aria-label="Previous month"
            onClick={() => setMonth((m) => m.subtract(1, 'month'))}
          >
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <strong>{month.format('MMMM YYYY')}</strong>
          <button
            type="button"
            className="m-icon-pill"
            aria-label="Next month"
            onClick={() => setMonth((m) => m.add(1, 'month'))}
          >
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="m-grid-2">
          <StatTile label="Present days" value={String(presentTotal)} tone="green" />
          <StatTile label="Late arrivals" value={String(lateTotal)} tone="late" />
          <StatTile label="Leave days" value={String(leaveTotal)} tone="blue" />
          <StatTile label="Attendance rate" value={`${rate}%`} tone="indigo" />
        </div>

        <div className="m-card">
          <div className="m-card-head">
            <h2 className="m-card-title">Attendance trend</h2>
          </div>
          {attendance.loading ? (
            <SkeletonRows rows={2} />
          ) : trendData.length === 0 ? (
            <EmptyState text="No attendance data for this month." />
          ) : (
            <div style={{ width: '100%', height: 180 }}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={trendData} margin={{ top: 8, right: 8, left: -24, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#ECE8F8" />
                  <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#5B6579' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#5B6579' }} />
                  <Tooltip />
                  <Line type="monotone" dataKey="count" stroke="#5B4BDB" strokeWidth={2.5} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="m-grid-3">
          <button
            type="button"
            className="m-pill-btn"
            disabled={!summary.length || exporting}
            onClick={() =>
              void runExport(() =>
                downloadExcelReport(summary, SUMMARY_EXPORT_COLUMNS, {
                  filename: `teamattend-summary-${fileSuffix}.xlsx`,
                  sheetName: 'Summary',
                  title: 'TeamAttend Monthly Summary',
                  subtitle: periodLabel,
                }),
              )
            }
          >
            <FileSpreadsheet size={14} aria-hidden="true" />
            <span>Excel</span>
          </button>
          <button
            type="button"
            className="m-pill-btn"
            disabled={!summary.length || exporting}
            onClick={exportSummaryCsv}
          >
            <Download size={14} aria-hidden="true" />
            <span>CSV</span>
          </button>
          <button
            type="button"
            className="m-pill-btn"
            disabled={!summary.length || exporting}
            onClick={() =>
              void runExport(() =>
                downloadPdfReport(summary, SUMMARY_EXPORT_COLUMNS, {
                  filename: `teamattend-summary-${fileSuffix}.pdf`,
                  sheetName: 'Summary',
                  title: 'TeamAttend Monthly Summary',
                  subtitle: periodLabel,
                }),
              )
            }
          >
            <FileText size={14} aria-hidden="true" />
            <span>PDF</span>
          </button>
        </div>

        {sharedError && <InlineError message={sharedError} onRetry={retryAll} />}

        <div className="m-card">
          <div className="m-card-head">
            <h2 className="m-card-title">Lowest attendance</h2>
          </div>
          {directory.loading ? (
            <SkeletonRows rows={3} />
          ) : lowestAttendance.length === 0 ? (
            <EmptyState text="No summary records for this month." />
          ) : (
            <div className="m-list">
              {lowestAttendance.map((r) => (
                <ListRow
                  key={r.employeeUid}
                  to={`/admin/employees/${r.employeeUid}`}
                  leading={<Avatar name={r.name} size={36} />}
                  title={r.name}
                  subtitle={`${r.presentDays} present · ${r.lateDays} late · ${r.leaveDays} leave`}
                  trailing={<StatusChip label={`${r.presentDays}d`} tone={r.presentDays === 0 ? 'red' : 'indigo'} />}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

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
            <option value="Needs review">Needs review</option>
            <option value="Incomplete">Incomplete</option>
            <option value="In Progress">In Progress</option>
            <option value="__auto__">Auto check-out</option>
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
