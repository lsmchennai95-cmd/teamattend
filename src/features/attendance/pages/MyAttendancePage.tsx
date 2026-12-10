import { useMemo, useState } from 'react';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { useSession } from '@/features/auth/hooks/useSession';
import type { WithId } from '@/lib/firebase';
import type { Attendance } from '@/types';
import { formatDate, formatDuration, formatTime, monthBounds, officeNow } from '@/utils/date';
import { AttendanceStatusBadge } from '../components/AttendanceStatusBadge';
import { useEmployeeAttendance } from '../hooks/useAttendance';

type Row = WithId<Attendance>;

const COLUMNS: Column<Row>[] = [
  {
    key: 'date',
    header: 'Date',
    render: (r) => formatDate(r.attendanceDate),
    searchValue: (r) => formatDate(r.attendanceDate),
  },
  { key: 'in', header: 'Clock in', render: (r) => formatTime(r.clockInAt) },
  { key: 'out', header: 'Clock out', render: (r) => formatTime(r.clockOutAt) },
  { key: 'worked', header: 'Worked', render: (r) => formatDuration(r.workingMinutes) },
  { key: 'late', header: 'Late by', render: (r) => (r.lateMinutes ? `${r.lateMinutes} min` : '—') },
  {
    key: 'status',
    header: 'Status',
    render: (r) => <AttendanceStatusBadge status={r.status} />,
    searchValue: (r) => r.status,
  },
];

export default function MyAttendancePage() {
  const { profile } = useSession();
  const [month, setMonth] = useState(officeNow);
  const { first, last } = monthBounds(month);
  const { data, loading, error, retry } = useEmployeeAttendance(profile?.uid, first, last);
  const rows = useMemo(() => data.slice().sort((a, b) => b.attendanceDate.localeCompare(a.attendanceDate)), [data]);

  return (
    <>
      <PageHeader
        eyebrow="PERSONAL SPACE"
        title="Attendance"
        description="Your clock-in history, working time and late arrivals."
        actions={<MonthPicker month={month} onChange={setMonth} />}
      />
      <DataTable
        rows={rows}
        columns={COLUMNS}
        rowKey={(r) => r.id}
        loading={loading}
        error={error}
        onRetry={retry}
        emptyText="No attendance recorded for this month."
      />
    </>
  );
}
