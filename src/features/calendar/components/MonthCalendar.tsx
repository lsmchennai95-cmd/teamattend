import { AlertTriangle, Calendar, Check, Sun } from 'lucide-react';
import type { Attendance, Holiday } from '@/types';
import type { Dayjs } from '@/utils/date';

interface Props {
  month: Dayjs;
  today: string;
  attendance: Attendance[];
  leaveByDate: Map<string, number>;
  holidays: Holiday[] | ReadonlyMap<string, string>;
  compact?: boolean;
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Mon-to-Sun month grid. Uses text/icon cues in addition to color for WCAG compliance. */
export function MonthCalendar({ month, today, attendance, leaveByDate, holidays, compact = false }: Props) {
  const start = month.startOf('month');
  // Convert Sunday (0) .. Saturday (6) into Monday (0) .. Sunday (6)
  const leading = (start.day() + 6) % 7;
  const cells = Array.from({ length: leading + month.daysInMonth() }, (_, i) =>
    i < leading ? null : start.add(i - leading, 'day'),
  );

  return (
    <div
      className={`calendar-grid ${compact ? 'compact' : ''}`}
      role="grid"
      aria-label={month.format('MMMM YYYY')}
    >
      {WEEKDAYS.map((d) => (
        <div key={d} className="calendar-weekday" role="columnheader">
          {d}
        </div>
      ))}
      {cells.map((day, i) => {
        if (!day) return <div key={`pad-${i}`} className="calendar-cell empty-cell" />;
        const date = day.format('YYYY-MM-DD');
        const isSunday = day.day() === 0;
        const row = attendance.find((a) => a.attendanceDate === date);
        const leave = leaveByDate.get(date);
        const holidayName = Array.isArray(holidays)
          ? holidays.find((h) => h.date === date && h.active !== false)?.name
          : holidays.get(date);

        const tone = holidayName || isSunday
          ? 'holiday'
          : row
            ? row.isLate
              ? 'late'
              : 'present'
            : leave
              ? 'leave'
              : 'neutral';

        const statusLabel = holidayName
          ? `Holiday: ${holidayName}`
          : isSunday
            ? 'Weekly holiday (Sunday)'
            : row
              ? `${row.status}`
              : leave
                ? leave === 0.5
                  ? 'Half-day leave'
                  : 'Leave'
                : 'No record';

        if (compact) {
          return (
            <div
              key={date}
              className={`calendar-cell compact ${tone} ${date === today ? 'today' : ''}`}
              role="gridcell"
              title={`${day.format('ddd, D MMM')}: ${statusLabel}`}
              aria-label={`${day.format('D MMMM')}, ${statusLabel}`}
            >
              <span className="calendar-day">{day.date()}</span>
              <span className="cal-mini-cue" aria-hidden="true">
                {tone === 'present' ? '✓' : tone === 'late' ? '!' : tone === 'leave' ? 'L' : tone === 'holiday' ? '•' : ''}
              </span>
            </div>
          );
        }

        return (
          <div key={date} className={`calendar-cell ${tone} ${date === today ? 'today' : ''}`} role="gridcell">
            <span className="calendar-day">{day.date()}</span>
            {holidayName && (
              <span className="cal-tag holiday">
                <Sun size={10} aria-hidden="true" /> {holidayName}
              </span>
            )}
            {!holidayName && isSunday && (
              <span className="cal-tag holiday">Weekly off</span>
            )}
            {row && (
              <span className={`cal-tag ${row.isLate ? 'orange' : 'green'}`}>
                {row.isLate ? <AlertTriangle size={10} aria-hidden="true" /> : <Check size={10} aria-hidden="true" />}{' '}
                {row.status}
              </span>
            )}
            {leave && (
              <span className="cal-tag purple">
                <Calendar size={10} aria-hidden="true" /> {leave === 0.5 ? 'Half-day leave' : 'Leave'}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
