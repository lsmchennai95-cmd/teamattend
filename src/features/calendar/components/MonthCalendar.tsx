import type { Attendance, Holiday } from '@/types';
import type { Dayjs } from '@/utils/date';

interface Props {
  month: Dayjs;
  today: string;
  attendance: Attendance[];
  leaveByDate: Map<string, number>;
  holidays: Holiday[];
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Presentational month grid. Present = green, late = orange, leave = purple, holiday = blue. */
export function MonthCalendar({ month, today, attendance, leaveByDate, holidays }: Props) {
  const start = month.startOf('month');
  const leading = start.day();
  const cells = Array.from({ length: leading + month.daysInMonth() }, (_, i) =>
    i < leading ? null : start.add(i - leading, 'day'),
  );

  return (
    <div className="calendar-grid" role="grid" aria-label={month.format('MMMM YYYY')}>
      {WEEKDAYS.map((d) => (
        <div key={d} className="calendar-weekday" role="columnheader">
          {d}
        </div>
      ))}
      {cells.map((day, i) => {
        if (!day) return <div key={`pad-${i}`} className="calendar-cell empty-cell" />;
        const date = day.format('YYYY-MM-DD');
        const row = attendance.find((a) => a.attendanceDate === date);
        const leave = leaveByDate.get(date);
        const holiday = holidays.find((h) => h.date === date);
        return (
          <div key={date} className={`calendar-cell ${date === today ? 'today' : ''}`} role="gridcell">
            <span className="calendar-day">{day.date()}</span>
            {holiday && <span className="cal-tag blue">{holiday.name}</span>}
            {row && <span className={`cal-tag ${row.isLate ? 'orange' : 'green'}`}>{row.status}</span>}
            {leave && <span className="cal-tag purple">{leave === 0.5 ? 'Half-day leave' : 'Leave'}</span>}
          </div>
        );
      })}
    </div>
  );
}
