import { useCallback, useMemo, useState } from 'react';
import { InlineError } from '@/components/feedback/InlineError';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { Card } from '@/components/ui/Card';
import { useEmployeeAttendance } from '@/features/attendance/hooks/useAttendance';
import { useSession } from '@/features/auth/hooks/useSession';
import { useMyLeave } from '@/features/leave/hooks/useLeave';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import type { WithId } from '@/services/supabase/realtime';
import { leaveDaysByDate } from '@/services/leave/leaveUsage';
import type { Holiday } from '@/types';
import { monthBounds, officeNow } from '@/utils/date';
import { MonthCalendar } from '../components/MonthCalendar';
import { subscribeHolidays } from '@/services/supabase/office-settings.service';

export default function CalendarPage() {
  const { profile } = useSession();
  const today = useOfficeToday();
  const [month, setMonth] = useState(officeNow);
  const { first, last } = monthBounds(month);

  const attendance = useEmployeeAttendance(profile?.uid, first, last);
  const leave = useMyLeave(profile?.uid);
  const holidaysSub = useCallback(
    (onData: (rows: WithId<Holiday>[]) => void, onError: (e: Error) => void) =>
      subscribeHolidays(first, last, onData, onError),
    [first, last],
  );
  const holidays = useLiveQuery<WithId<Holiday>[]>(holidaysSub, []);
  const leaveByDate = useMemo(() => leaveDaysByDate(leave.data), [leave.data]);

  return (
    <>
      <PageHeader
        eyebrow="PERSONAL SPACE"
        title="Calendar"
        description="Your attendance, leave and company holidays by month."
        actions={<MonthPicker month={month} onChange={setMonth} />}
      />
      <Card className="calendar-card">
        {attendance.error && <InlineError message={attendance.error} onRetry={attendance.retry} />}
        {leave.error && <InlineError message={leave.error} onRetry={leave.retry} />}
        {holidays.error && <InlineError message={holidays.error} onRetry={holidays.retry} />}
        <div className="cal-legend" style={{ marginBottom: 14 }}>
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
        <MonthCalendar
          month={month}
          today={today}
          attendance={attendance.data}
          leaveByDate={leaveByDate}
          holidays={holidays.data}
        />
      </Card>
    </>
  );
}
