import { useCallback, useMemo, useState } from 'react';
import { Alert } from '@/components/feedback/Alert';
import { MonthPicker } from '@/components/common/MonthPicker';
import { PageHeader } from '@/components/common/PageHeader';
import { Card } from '@/components/ui/Card';
import { useEmployeeAttendance } from '@/features/attendance/hooks/useAttendance';
import { useSession } from '@/features/auth/hooks/useSession';
import { useMyLeave } from '@/features/leave/hooks/useLeave';
import { useLiveQuery } from '@/hooks/useLiveQuery';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import type { WithId } from '@/lib/firebase';
import { leaveDaysByDate } from '@/services/leave/leaveUsage';
import type { Holiday } from '@/types';
import { monthBounds, officeNow } from '@/utils/date';
import { MonthCalendar } from '../components/MonthCalendar';
import { subscribeHolidays } from '../services/holidayService';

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
  const error = attendance.error ?? leave.error ?? holidays.error;

  return (
    <>
      <PageHeader
        eyebrow="PERSONAL SPACE"
        title="Calendar"
        description="Your attendance, leave and company holidays by month."
        actions={<MonthPicker month={month} onChange={setMonth} />}
      />
      {error && <Alert tone="error">{error}</Alert>}
      <Card className="calendar-card">
        <div className="chart-legend">
          <span>
            <i className="legend-green" /> Present
          </span>
          <span>
            <i className="legend-orange" /> Late
          </span>
          <span>
            <i className="legend-purple" /> Leave
          </span>
          <span>
            <i className="legend-blue" /> Holiday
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
