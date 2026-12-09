import { useMemo, useState } from 'react';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { useEmployeeDirectory } from '@/features/employees/hooks/useEmployees';
import type { WithId } from '@/lib/firebase';
import type { Attendance } from '@/types';
import { formatDate, formatDuration, formatTime, monthBounds, officeNow } from '@/utils/date';
import { AttendanceStatusBadge } from '../components/AttendanceStatusBadge';
import { useTeamAttendance } from '../hooks/useAttendance';

type Row = WithId<Attendance> & { employeeName: string };

const COLUMNS: Column<Row>[] = [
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
    render: (r) => <AttendanceStatusBadge status={r.status} />,
    searchValue: (r) => r.status,
  },
];

export default function AdminAttendancePage() {
  const [month, setMonth] = useState(officeNow);
  const { first, last } = monthBounds(month);
  const attendance = useTeamAttendance(first, last);
  const directory = useEmployeeDirectory();

  const rows = useMemo<Row[]>(
    () =>
      attendance.data
        .map((a) => ({ ...a, employeeName: directory.byUid.get(a.employeeUid)?.name ?? 'Unknown employee' }))
        .sort(
          (a, b) => b.attendanceDate.localeCompare(a.attendanceDate) || a.employeeName.localeCompare(b.employeeName),
        ),
    [attendance.data, directory.byUid],
  );

  return (
    <>
      <PageHeader
        eyebrow="TEAM MANAGEMENT"
        title="Attendance"
        description="Team clock-in records for the selected month."
        actions={<MonthPicker month={month} onChange={setMonth} />}
      />
      <DataTable
        rows={rows}
        columns={COLUMNS}
        rowKey={(r) => r.id}
        loading={attendance.loading}
        error={attendance.error ?? directory.error}
        emptyText="No attendance recorded for this month."
      />
    </>
  );
}
