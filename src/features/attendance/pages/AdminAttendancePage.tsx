import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FileSpreadsheet, FileText, Plus } from 'lucide-react';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Badge } from '@/components/ui/Badge';
import { useToast } from '@/contexts/toastContext';
import { useCan } from '@/features/auth/hooks/useCan';
import { useSession } from '@/features/auth/hooks/useSession';
import { useEmployeeDirectory } from '@/features/employees/hooks/useEmployees';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { computeAttendanceTiming } from '@/services/attendance/attendanceInsights';
import {
  ATTENDANCE_EXPORT_COLUMNS,
  downloadExcelReport,
  downloadPdfReport,
} from '@/services/supabase/reports.service';
import type { WithId } from '@/services/supabase/realtime';
import { formatHHmm, istMinutesOfDay } from '@/lib/time';
import type { Attendance, AttendanceStatus } from '@/types';
import { formatDate, formatDuration, formatTime, monthBounds, officeNow, toJsDate } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { AttendanceStatusBadge } from '../components/AttendanceStatusBadge';
import { CorrectionDialog, type CorrectionTarget } from '../components/CorrectionDialog';
import { useTeamAttendance } from '../hooks/useAttendance';

type Row = WithId<Attendance> & {
  employeeName: string;
  breakMinutes: number;
  earlyDepartureMinutes: number;
};

const STATUSES: AttendanceStatus[] = ['Present', 'Late', 'Half Day', 'Incomplete', 'In Progress'];
const hhmm = (ts: Attendance['clockOutAt'] | undefined) => {
  const d = toJsDate(ts);
  return d ? formatHHmm(istMinutesOfDay(d)) : '';
};

/** Team clock-in records with break & early-departure timing, filters, exports, and admin corrections. */
export default function AdminAttendancePage() {
  const { user } = useSession();
  const { notify } = useToast();
  const canCorrect = useCan('correctAttendance');
  const { config, holidays } = useOfficeConfig();
  const [month, setMonth] = useState(officeNow);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [exporting, setExporting] = useState(false);
  const bounds = monthBounds(month);
  const first = fromDate || bounds.first;
  const last = toDate || bounds.last;
  const attendance = useTeamAttendance(first, last);
  const directory = useEmployeeDirectory();
  const [params, setParams] = useSearchParams();
  const employeeFilter = params.get('employee') ?? '';
  const statusFilter = params.get('status') ?? '';
  const setFilter = (name: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
  };
  const [target, setTarget] = useState<CorrectionTarget | null>(null);
  const employees = useMemo(
    () => directory.data.filter((u) => u.role === 'employee').sort((a, b) => a.name.localeCompare(b.name)),
    [directory.data],
  );

  const rows = useMemo<Row[]>(
    () =>
      attendance.data
        .filter((a) => (!employeeFilter || a.employeeUid === employeeFilter) && (!statusFilter || a.status === statusFilter))
        .map((a) => {
          const timing = computeAttendanceTiming(a, config, holidays);
          return {
            ...a,
            employeeName: directory.byUid.get(a.employeeUid)?.name ?? 'Unknown employee',
            breakMinutes: timing.breakMinutes,
            earlyDepartureMinutes: timing.earlyDepartureMinutes,
          };
        })
        .sort(
          (a, b) => b.attendanceDate.localeCompare(a.attendanceDate) || a.employeeName.localeCompare(b.employeeName),
        ),
    [attendance.data, directory.byUid, employeeFilter, statusFilter, config, holidays],
  );

  const nameOf = (uid: string) => directory.byUid.get(uid)?.name ?? 'Unknown employee';

  const exportRecords = async (kind: 'excel' | 'pdf') => {
    setExporting(true);
    try {
      const suffix = fromDate || toDate ? `${first}_to_${last}` : month.format('YYYY-MM');
      const meta = {
        filename: `team-attendance-${suffix}.${kind === 'excel' ? 'xlsx' : 'pdf'}`,
        sheetName: 'Attendance',
        title: 'TeamAttend Team Attendance Report',
        subtitle: `${first} to ${last} · ${rows.length} record(s)`,
      };
      if (kind === 'excel') await downloadExcelReport(rows, ATTENDANCE_EXPORT_COLUMNS(nameOf), meta);
      else await downloadPdfReport(rows, ATTENDANCE_EXPORT_COLUMNS(nameOf), meta);
    } catch (e) {
      notify(toErrorMessage(e, 'Could not export attendance records.'), 'error');
    } finally {
      setExporting(false);
    }
  };

  const columns: Column<Row>[] = [
    {
      key: 'date',
      header: 'Date',
      render: (r) => formatDate(r.attendanceDate),
      searchValue: (r) => r.attendanceDate,
      sortValue: (r) => r.attendanceDate,
    },
    {
      key: 'employee',
      header: 'Employee',
      render: (r) => r.employeeName,
      searchValue: (r) => `${r.employeeName} ${r.employeeId ?? ''}`,
      sortValue: (r) => r.employeeName,
    },
    {
      key: 'id',
      header: 'Employee ID',
      render: (r) => r.employeeId ?? '—',
      sortValue: (r) => r.employeeId ?? '',
    },
    { key: 'in', header: 'Clock in', render: (r) => formatTime(r.clockInAt) },
    { key: 'out', header: 'Clock out', render: (r) => formatTime(r.clockOutAt) },
    {
      key: 'worked',
      header: 'Working hours',
      render: (r) => formatDuration(r.workingMinutes),
      sortValue: (r) => r.workingMinutes,
    },
    {
      key: 'break',
      header: 'Break',
      render: (r) => (r.breakMinutes > 0 ? `${r.breakMinutes}m` : '—'),
      sortValue: (r) => r.breakMinutes,
    },
    {
      key: 'timing',
      header: 'Indicators',
      render: (r) => (
        <div className="action-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {r.isLate ? (
            <Badge tone="orange">+{r.lateMinutes}m late</Badge>
          ) : (
            <Badge tone="green">On time</Badge>
          )}
          {r.earlyDepartureMinutes > 0 && <Badge tone="danger">-{r.earlyDepartureMinutes}m early</Badge>}
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <>
          <AttendanceStatusBadge status={r.status} />
          {r.corrections?.length ? <span className="table-note"> corrected</span> : null}
        </>
      ),
      searchValue: (r) => r.status,
      sortValue: (r) => r.status,
    },
    {
      key: 'fix',
      header: 'Actions',
      render: (r) =>
        canCorrect ? (
          <button
            type="button"
            className="btn subtle table-action"
            onClick={() => {
              const p = directory.byUid.get(r.employeeUid);
              setTarget({
                employee: { uid: r.employeeUid, employeeId: r.employeeId ?? p?.employeeId ?? '', name: r.employeeName },
                date: r.attendanceDate,
                clockIn: hhmm(r.clockInAt),
                clockOut: hhmm(r.clockOutAt),
              });
            }}
          >
            Correct
          </button>
        ) : null,
    },
  ];

  return (
    <>
      <PageHeader
        eyebrow="WORKSPACE"
        title="Attendance"
        description="Team clock-in records, working hours, break duration, late arrivals, and early departures."
        actions={
          <div className="action-row" style={{ flexWrap: 'wrap' }}>
            <MonthPicker month={month} onChange={setMonth} />
            <button
              type="button"
              className="btn ghost"
              disabled={!rows.length || exporting}
              onClick={() => void exportRecords('excel')}
            >
              <FileSpreadsheet size={15} aria-hidden="true" /> Excel
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={!rows.length || exporting}
              onClick={() => void exportRecords('pdf')}
            >
              <FileText size={15} aria-hidden="true" /> PDF
            </button>
            {canCorrect && (
              <button type="button" className="btn primary" onClick={() => setTarget({})}>
                <Plus size={16} aria-hidden="true" /> Add missing day
              </button>
            )}
          </div>
        }
      />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        loading={attendance.loading}
        error={attendance.error ?? directory.error}
        onRetry={() => {
          attendance.retry();
          directory.retry();
        }}
        searchPlaceholder="Search employee or ID"
        emptyText={
          employeeFilter || statusFilter || fromDate || toDate
            ? 'No attendance matches these filters.'
            : 'No attendance recorded for this period.'
        }
        toolbar={
          <div className="filters">
            <label>
              Employee
              <select value={employeeFilter} onChange={(e) => setFilter('employee', e.target.value)} aria-label="Employee">
                <option value="">All employees</option>
                {employees.map((u) => (
                  <option key={u.uid} value={u.uid}>
                    {u.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Status
              <select value={statusFilter} onChange={(e) => setFilter('status', e.target.value)} aria-label="Status">
                <option value="">Any status</option>
                {STATUSES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              From
              <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
            </label>
            <label>
              To
              <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
            </label>
          </div>
        }
      />
      {target && (
        <CorrectionDialog
          key={`${target.employee?.uid ?? 'new'}-${target.date ?? ''}`}
          target={target}
          employees={employees}
          actorUid={user?.id ?? ''}
          onClose={() => setTarget(null)}
        />
      )}
    </>
  );
}
