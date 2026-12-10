import { Clock3 } from 'lucide-react';
import { InlineError } from '@/components/feedback/InlineError';
import { Card } from '@/components/ui/Card';
import type { WithId } from '@/lib/firebase';
import type { Attendance } from '@/types';
import { formatDuration, formatTime, officeNow } from '@/utils/date';

export function TodayAttendanceCard({
  attendance,
  error,
  onRetry,
}: {
  attendance: WithId<Attendance> | null;
  error?: string | null;
  onRetry?: () => void;
}) {
  const clockedIn = Boolean(attendance?.clockInAt);
  const clockedOut = Boolean(attendance?.clockOutAt);
  return (
    <Card title="Today’s attendance" subtitle={officeNow().format('dddd, MMMM D')} className="attendance-card">
      {error && <InlineError message={error} onRetry={onRetry} />}
      <div className="clock-content">
        <div className="clock-ring">
          <Clock3 size={31} />
        </div>
        <div>
          <div className="clock-label">{attendance ? 'CLOCKED IN' : 'YOUR DAY STARTS HERE'}</div>
          <div className="clock-time">{clockedIn ? formatTime(attendance?.clockInAt) : '--:-- --'}</div>
          <div className="clock-caption">
            {clockedOut
              ? `Clocked out ${formatTime(attendance?.clockOutAt)}`
              : clockedIn
                ? 'Clock in recorded'
                : 'Clock in to start tracking'}
          </div>
        </div>
        <div className="clock-meta">
          <span>STATUS</span>
          <b>{attendance?.status ?? 'Not started'}</b>
        </div>
      </div>
      <div className="clock-footer">
        <div>
          <span>Clock in</span>
          <b>{formatTime(attendance?.clockInAt)}</b>
        </div>
        <div>
          <span>Clock out</span>
          <b>{formatTime(attendance?.clockOutAt)}</b>
        </div>
        <div>
          <span>Duration</span>
          <b>{formatDuration(attendance?.workingMinutes)}</b>
        </div>
      </div>
    </Card>
  );
}
