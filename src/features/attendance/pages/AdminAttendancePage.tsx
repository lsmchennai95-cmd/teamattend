import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { useCan } from '@/features/auth/hooks/useCan';
import { useSession } from '@/features/auth/hooks/useSession';
import { useEmployeeDirectory } from '@/features/employees/hooks/useEmployees';
import type { WithId } from '@/services/supabase/realtime';
import { formatHHmm, istMinutesOfDay } from '@/lib/time';
import type { Attendance, AttendanceStatus } from '@/types';
import { formatDate, formatDuration, formatTime, monthBounds, officeNow, toJsDate } from '@/utils/date';
import { AttendanceStatusBadge } from '../components/AttendanceStatusBadge';
import { CorrectionDialog, type CorrectionTarget } from '../components/CorrectionDialog';
import { useTeamAttendance } from '../hooks/useAttendance';

type Row = WithId<Attendance> & { employeeName: string };

const STATUSES: AttendanceStatus[] = ['Present', 'Late', 'Half Day', 'Incomplete', 'In Progress'];
const hhmm = (ts: Attendance['clockOutAt'] | undefined) => {
  const d = toJsDate(ts);
  return d ? formatHHmm(istMinutesOfDay(d)) : '';
};

/** Team clock-in records for a month; admins correct a day or add a missing one (reason + audit). */
export default function AdminAttendancePage() {
  const { user } = useSession();
  const canCorrect = useCan('correctAttendance');
  const [month, setMonth] = useState(officeNow);
  const { first, last } = monthBounds(month);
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
        .map((a) => ({ ...a, employeeName: directory.byUid.get(a.employeeUid)?.name ?? 'Unknown employee' }))
        .sort(
          (a, b) => b.attendanceDate.localeCompare(a.attendanceDate) || a.employeeName.localeCompare(b.employeeName),
        ),
    [attendance.data, directory.byUid, employeeFilter, statusFilter],
  );

  const columns: Column<Row>[] = [
    { key: 'date', header: 'Date', render: (r) => formatDate(r.attendanceDate), searchValue: (r) => r.attendanceDate },
    {
      key: 'employee',
      header: 'Employee',
      render: (r) => r.employeeName,
      searchValue: (r) => `${r.employeeName} ${r.employeeId ?? ''}`,
    },
    { key: 'id', header: 'Employee ID', render: (r) => r.employeeId ?? '—' },
    { key: 'in', header: 'Clock in', render: (r) => formatTime(r.clockInAt) },
    { key: 'out', header: 'Clock out', render: (r) => formatTime(r.clockOutAt) },
    { key: 'worked', header: 'Worked', render: (r) => formatDuration(r.workingMinutes) },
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
    },
    {
      key: 'fix',
      header: '',
      render: (r) =>
        canCorrect ? (
          <button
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
        eyebrow="TEAM MANAGEMENT"
        title="Attendance"
        description="Team clock-in records for the selected month. Status is computed from the clock times and office settings."
        actions={
          <div className="action-row">
            <MonthPicker month={month} onChange={setMonth} />
            {canCorrect && (
              <button className="btn primary" onClick={() => setTarget({})}>
                <Plus size={16} /> Add missing day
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
        emptyText={
          employeeFilter || statusFilter
            ? 'No attendance matches these filters this month.'
            : 'No attendance recorded for this month.'
        }
        toolbar={
          <div className="filters">
            <select value={employeeFilter} onChange={(e) => setFilter('employee', e.target.value)} aria-label="Employee">
              <option value="">All employees</option>
              {employees.map((u) => (
                <option key={u.uid} value={u.uid}>
                  {u.name}
                </option>
              ))}
            </select>
            <select value={statusFilter} onChange={(e) => setFilter('status', e.target.value)} aria-label="Status">
              <option value="">Any status</option>
              {STATUSES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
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
