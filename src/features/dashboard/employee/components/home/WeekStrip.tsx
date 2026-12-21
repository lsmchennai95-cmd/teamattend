import type { MobileCalendarDayEntry } from '@/features/attendance/utils/mobileCalendarMap';
import { formatDate } from '@/utils/date';

const SHORT_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function dayStatusMeta(entry: MobileCalendarDayEntry): {
  toneClass: string;
  label: string;
} {
  if (entry.cellTone === 'holiday_sandwich_leave') {
    return { toneClass: 'is-holiday-sandwich-leave', label: 'Leave' };
  }
  if (entry.cellTone === 'holiday_sandwich_lop') {
    return { toneClass: 'is-holiday-sandwich-lop', label: 'LOP' };
  }
  if (entry.cellTone === 'sandwich_leave') {
    return { toneClass: 'is-sandwich-leave', label: 'Leave' };
  }
  if (entry.cellTone === 'sandwich_lop') {
    return { toneClass: 'is-sandwich-lop', label: 'LOP' };
  }
  if (entry.kind === 'holiday') {
    return { toneClass: 'is-holiday', label: 'Holiday' };
  }
  if (entry.kind === 'leave') {
    if (entry.isLopDay && entry.leave?.status !== 'pending') {
      return { toneClass: 'is-absent', label: 'LOP' };
    }
    return {
      toneClass: entry.leave?.status === 'pending' ? 'is-pending-leave' : 'is-leave',
      label: entry.leave?.status === 'pending' ? 'Pending' : 'Leave',
    };
  }
  if (entry.kind === 'worked') {
    const isAuto = Boolean(entry.attendance?.autoCheckedOut || entry.attendance?.checkOutSource === 'auto');
    if (isAuto) return { toneClass: 'is-late', label: 'Auto' };
    if (entry.isLate) return { toneClass: 'is-late', label: 'Late' };
    if (entry.workingMinutes > 0) {
      const h = Math.floor(entry.workingMinutes / 60);
      return { toneClass: 'is-present', label: `${h}h` };
    }
    return { toneClass: 'is-present', label: 'In' };
  }
  if (entry.kind === 'weekly_off') {
    return { toneClass: 'is-off', label: 'Off' };
  }
  if (entry.kind === 'future') {
    return { toneClass: 'is-future', label: '—' };
  }
  return { toneClass: 'is-absent', label: 'Abs' };
}

function weekdayShort(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const idx = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return SHORT_WEEKDAYS[idx] ?? '';
}

export function WeekStrip({
  startKey,
  endKey,
  days,
  selectedDateKey,
  onSelectDay,
  loading,
}: {
  startKey: string;
  endKey: string;
  days: MobileCalendarDayEntry[];
  selectedDateKey?: string | null;
  onSelectDay: (entry: MobileCalendarDayEntry) => void;
  loading?: boolean;
}) {
  const rangePill = `${formatDate(startKey, 'MMM D')} – ${formatDate(endKey, 'MMM D')}`;

  return (
    <section className="m-week-card" aria-label="This week attendance">
      <div className="m-week-head">
        <h2 className="m-week-title">This Week Attendance</h2>
        <span className="m-week-range">{rangePill}</span>
      </div>

      {loading ? (
        <div className="m-week-grid">
          {Array.from({ length: 7 }, (_, i) => (
            <div key={i} className="m-week-day m-skel" />
          ))}
        </div>
      ) : (
        <div className="m-week-grid">
          {days.map((day) => {
            const meta = dayStatusMeta(day);
            const isSelected = selectedDateKey === day.dateKey;
            return (
              <button
                key={day.dateKey}
                type="button"
                onClick={() => onSelectDay(day)}
                className={[
                  'm-week-day',
                  meta.toneClass,
                  day.isToday ? 'is-today' : '',
                  isSelected ? 'is-selected' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-label={`${formatDate(day.dateKey, 'dddd D MMMM')}, ${day.summaryLabel}`}
              >
                <span className="m-week-dow">{weekdayShort(day.dateKey)}</span>
                <strong className="m-week-num">{day.dayNumber}</strong>
                <span className="m-week-dot" aria-hidden="true" />
                <span className="m-week-tag">{meta.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
