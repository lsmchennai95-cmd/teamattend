import { Link } from 'react-router-dom';
import { ArrowRight, FileClock } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { Card } from '@/components/ui/Card';
import { AttendanceStatusBadge } from '@/features/attendance/components/AttendanceStatusBadge';
import type { WithId } from '@/lib/firebase';
import type { Attendance } from '@/types';
import { formatDate } from '@/utils/date';

export function RecentActivityCard({
  rows,
  error,
  onRetry,
}: {
  rows: WithId<Attendance>[];
  error?: string | null;
  onRetry?: () => void;
}) {
  const recent = rows
    .slice()
    .sort((a, b) => b.attendanceDate.localeCompare(a.attendanceDate))
    .slice(0, 4);
  return (
    <Card
      title="Recent activity"
      subtitle="Your latest attendance records"
      className="activity-card"
      action={
        <Link className="inline-link" to="/employee/attendance">
          View all <ArrowRight size={14} />
        </Link>
      }
    >
      {error ? (
        <InlineError message={error} onRetry={onRetry} />
      ) : recent.length ? (
        <div className="activity-list">
          {recent.map((a) => (
            <div className="activity-row" key={a.id}>
              <div className="activity-icon">
                <FileClock size={16} />
              </div>
              <span>
                <b>{formatDate(a.attendanceDate, 'ddd, MMM D')}</b>
                <small>{a.clockOutAt ? 'Clocked in and out' : 'Attendance recorded'}</small>
              </span>
              <AttendanceStatusBadge status={a.status} />
            </div>
          ))}
        </div>
      ) : (
        <EmptyState text="Your attendance activity will show here." />
      )}
    </Card>
  );
}
