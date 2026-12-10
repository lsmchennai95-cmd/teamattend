import { useMemo, useState } from 'react';
import { InlineError } from '@/components/feedback/InlineError';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { DataTable, type Column } from '@/components/tables/DataTable';
import { Card } from '@/components/ui/Card';
import { useSession } from '@/features/auth/hooks/useSession';
import { MonthCalendar } from '@/features/calendar/components/MonthCalendar';
import { useMyLeave } from '@/features/leave/hooks/useLeave';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import type { WithId } from '@/lib/firebase';
import { leaveDaysByDate } from '@/services/leave/leaveUsage';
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
  const { holidays } = useOfficeConfig();
  const today = useOfficeToday();
  const [month, setMonth] = useState(officeNow);
  const { first, last } = monthBounds(month);
  const { data, loading, error, retry } = useEmployeeAttendance(profile?.uid, first, last);
  const leave = useMyLeave(profile?.uid);
  const leaveByDate = useMemo(() => leaveDaysByDate(leave.data), [leave.data]);
  const rows = useMemo(() => data.slice().sort((a, b) => b.attendanceDate.localeCompare(a.attendanceDate)), [data]);

  return (
    <>
      <PageHeader
        eyebrow="PERSONAL SPACE"
        title="Attendance"
        description="Your clock-in history, working time and late arrivals."
        actions={<MonthPicker month={month} onChange={setMonth} />}
      />
      <Card title={month.format('MMMM YYYY')} subtitle="Month view — Mon to Sun">
        {leave.error && <InlineError message={leave.error} onRetry={leave.retry} />}
        <MonthCalendar
          month={month}
          today={today}
          attendance={data}
          leaveByDate={leaveByDate}
          holidays={holidays}
          compact
        />
        <div className="cal-legend">
          <span>
            <i className="dot present" aria-hidden="true" /> Present
          </span>
          <span>
            <i className="dot late" aria-hidden="true" /> Late
          </span>
          <span>
            <i className="dot leave" aria-hidden="true" /> Leave
          </span>
          <span>
            <i className="dot holiday" aria-hidden="true" /> Holiday / Sun
          </span>
        </div>
      </Card>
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
