import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { Card } from '@/components/ui/Card';
import { AttendanceStatusBadge } from '@/features/attendance/components/AttendanceStatusBadge';
import type { WithId } from '@/services/supabase/realtime';
import type { Attendance } from '@/types';
import { formatDate, formatDuration, formatTime } from '@/utils/date';

export function RecentActivityCard({
  rows,
  loading = false,
  error,
  onRetry,
}: {
  rows: WithId<Attendance>[];
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
}) {
  const recent = rows
    .slice()
    .sort((a, b) => b.attendanceDate.localeCompare(a.attendanceDate))
    .slice(0, 5);

  return (
    <Card
      title="Recent activity"
      subtitle="Your latest attendance records"
      className="activity-card"
      action={
        <Link className="inline-link" to="/employee/attendance">
          View all <ArrowRight size={14} aria-hidden="true" />
        </Link>
      }
    >
      {error ? (
        <InlineError message={error} onRetry={onRetry} />
      ) : loading && !rows.length ? (
        <SkeletonRows rows={4} />
      ) : recent.length ? (
        <div className="activity-list">
          {recent.map((a) => {
            const dotTone = a.isLate ? 'orange' : a.status === 'Present' ? 'green' : 'blue';
            return (
              <div className="activity-row" key={a.id}>
                <span className={`activity-dot ${dotTone}`} aria-hidden="true" />
                <div className="activity-copy">
                  <b>{formatDate(a.attendanceDate, 'ddd, D MMM')}</b>
                  <small>
                    In {formatTime(a.clockInAt)}
                    {a.clockOutAt ? ` · Out ${formatTime(a.clockOutAt)} (${formatDuration(a.workingMinutes)})` : ' · In progress'}
                  </small>
                </div>
                <AttendanceStatusBadge status={a.status} />
              </div>
            );
          })}
        </div>
      ) : (
        <EmptyState
          text="Your attendance activity will appear here once you clock in."
          action={
            <Link className="btn subtle" to="/employee/attendance">
              Open attendance
            </Link>
          }
        />
      )}
    </Card>
  );
}
