import { useRef, type TouchEvent } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
  Clock3,
  Eye,
  Leaf,
  Minus,
  X,
} from 'lucide-react';
import { StatusChip } from '@/components/mobile';
import { formatDate, formatDuration, formatTime } from '@/utils/date';
import type { MobileCalendarDayEntry } from '../utils/mobileCalendarMap';
import { HolidayCategoryIcon } from './HolidayIcons';

const SHORT_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function dayShortLabel(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const idx = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return SHORT_WEEKDAYS[idx] ?? '';
}

function weekDayToneClass(day: MobileCalendarDayEntry): string {
  if (day.isToday) return 'tone-today';
  if (day.cellTone === 'holiday_sandwich_leave') return 'tone-holiday-sandwich-leave';
  if (day.cellTone === 'holiday_sandwich_lop') return 'tone-holiday-sandwich-lop';
  if (day.cellTone === 'sandwich_leave') return 'tone-sandwich-leave';
  if (day.cellTone === 'sandwich_lop') return 'tone-sandwich-lop';
  if (day.kind === 'holiday' && day.holiday) {
    if (day.holiday.holidayType === 'company') return 'tone-holiday-company';
    if (day.holiday.holidayType === 'optional') return 'tone-holiday-optional';
    return 'tone-holiday-gov';
  }
  if (day.isSunday || day.kind === 'weekly_off') return 'tone-off';
  if (day.isFuture) return 'tone-future';
  if (day.dotKind === 'late') return 'tone-late';
  if (day.dotKind === 'present') return 'tone-present';
  if (day.kind === 'leave') return 'tone-leave';
  if (day.dotKind === 'absent') return 'tone-absent';
  return 'tone-future';
}

function statusChipForDay(day: MobileCalendarDayEntry): {
  label: string;
  tone: 'green' | 'amber' | 'late' | 'red' | 'blue' | 'indigo' | 'pink' | 'grey' | 'orange';
} {
  if (day.cellTone === 'holiday_sandwich_leave') {
    return { label: 'Holiday sandwich (leave)', tone: 'pink' };
  }
  if (day.cellTone === 'holiday_sandwich_lop') {
    return { label: 'Holiday sandwich (LOP)', tone: 'red' };
  }
  if (day.cellTone === 'sandwich_leave') {
    return { label: 'Sandwich Sunday (leave)', tone: 'orange' };
  }
  if (day.cellTone === 'sandwich_lop') {
    return { label: 'Sandwich Sunday (LOP)', tone: 'red' };
  }
  if (day.kind === 'holiday' && day.holiday) {
    if (day.holiday.holidayType === 'company') return { label: 'Company Holiday', tone: 'green' };
    if (day.holiday.holidayType === 'optional') return { label: 'Optional Holiday', tone: 'amber' };
    return { label: 'Govt. Holiday', tone: 'pink' };
  }
  if (day.kind === 'leave') {
    return day.leave?.status === 'pending'
      ? { label: 'Pending Leave', tone: 'indigo' }
      : { label: 'On Leave', tone: 'blue' };
  }
  if (day.kind === 'worked') {
    if (day.isLate) return { label: `Late (+${day.lateMinutes}m)`, tone: 'late' };
    if (day.attendance && !day.attendance.clockOutAt && day.isToday) return { label: 'In Progress', tone: 'green' };
    return { label: 'Present', tone: 'green' };
  }
  if (day.isSunday || day.kind === 'weekly_off') return { label: 'Weekly Off', tone: 'grey' };
  if (day.isFuture) return { label: 'Scheduled', tone: 'grey' };
  return { label: 'Absent', tone: 'red' };
}

export function MobileAttendanceWeekView({
  days,
  selectedDate,
  onSelectDate,
  onShiftWeek,
  onOpenDayView,
}: {
  days: MobileCalendarDayEntry[];
  selectedDate: string;
  onSelectDate: (dateKey: string) => void;
  onShiftWeek: (deltaWeeks: number) => void;
  onOpenDayView: (dateKey: string) => void;
}) {
  const touchStartX = useRef<number | null>(null);

  const selected = days.find((d) => d.dateKey === selectedDate) ?? days[0] ?? null;

  const overview = days.reduce(
    (acc, d) => {
      if (d.kind === 'holiday') acc.holiday += 1;
      if (!d.isFuture) {
        if (d.dotKind === 'present') acc.present += 1;
        else if (d.dotKind === 'late') {
          acc.present += 1;
          acc.late += 1;
        } else if (d.dotKind === 'approved_leave') acc.leave += 1;
        else if (d.dotKind === 'absent') acc.absent += 1;
      }
      return acc;
    },
    { present: 0, late: 0, absent: 0, leave: 0, holiday: 0 },
  );

  const onTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    touchStartX.current = e.touches[0]?.clientX ?? null;
  };

  const onTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    if (touchStartX.current === null) return;
    const endX = e.changedTouches[0]?.clientX;
    if (typeof endX === 'number') {
      const dx = endX - touchStartX.current;
      if (Math.abs(dx) > 48) {
        onShiftWeek(dx < 0 ? 1 : -1);
      }
    }
    touchStartX.current = null;
  };

  return (
    <div className="m-att-week-stack">
      <section
        className="m-att-cal-card"
        aria-label="Weekly attendance cards"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        <div className="m-att-week-strip-head">
          <button
            type="button"
            className="m-att-week-step-btn"
            aria-label="Previous week"
            onClick={() => onShiftWeek(-1)}
          >
            <ChevronLeft size={16} aria-hidden="true" />
          </button>
          <span className="m-att-week-hint">Swipe or tap a day</span>
          <button
            type="button"
            className="m-att-week-step-btn"
            aria-label="Next week"
            onClick={() => onShiftWeek(1)}
          >
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="m-att-week-cards">
          {days.map((day) => {
            const isSelected = day.dateKey === selectedDate;
            const toneClass = weekDayToneClass(day);
            return (
              <button
                key={day.dateKey}
                type="button"
                onClick={() => onSelectDate(day.dateKey)}
                aria-pressed={isSelected}
                aria-label={`${formatDate(day.dateKey, 'D MMMM')}${day.isToday ? ', today' : ''}, ${day.summaryLabel.toLowerCase()}`}
                className={`m-att-week-day-card ${toneClass} ${isSelected ? 'is-selected' : ''}`}
              >
                <span className="m-att-week-day-name">{dayShortLabel(day.dateKey)}</span>
                <strong className="m-att-week-day-num">{day.dayNumber}</strong>
                <span className="m-att-week-day-icon" aria-hidden="true">
                  {day.kind === 'holiday' && day.holiday ? (
                    <HolidayCategoryIcon kind={day.holiday.holidayType} size={13} />
                  ) : day.isSunday || day.kind === 'weekly_off' ? (
                    <Minus size={13} />
                  ) : day.isFuture ? (
                    <CircleDashed size={13} />
                  ) : day.dotKind === 'late' ? (
                    <Clock3 size={13} />
                  ) : day.dotKind === 'present' || day.isToday ? (
                    <Check size={13} strokeWidth={2.8} />
                  ) : day.kind === 'leave' ? (
                    <Leaf size={13} />
                  ) : day.dotKind === 'absent' ? (
                    <X size={13} />
                  ) : (
                    <CircleDashed size={13} />
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="m-att-week-overview-card" aria-label="Weekly overview">
        <h2 className="m-att-card-heading">Weekly overview</h2>
        <div className="m-att-week-overview-grid">
          <div className="m-att-week-ov-item tone-present">
            <strong>{overview.present}</strong>
            <span>Present</span>
          </div>
          <div className="m-att-week-ov-item tone-late">
            <strong>{overview.late}</strong>
            <span>Late</span>
          </div>
          <div className="m-att-week-ov-item tone-absent">
            <strong>{overview.absent}</strong>
            <span>Absent</span>
          </div>
          <div className="m-att-week-ov-item tone-leave">
            <strong>{overview.leave}</strong>
            <span>Leave</span>
          </div>
          <div className="m-att-week-ov-item tone-holiday">
            <strong>{overview.holiday}</strong>
            <span>Holiday</span>
          </div>
        </div>
      </section>

      {selected && (
        <section className="m-att-cal-card m-att-week-selected-card" aria-label="Selected day summary">
          <div className="m-row-between">
            <div>
              <h2 className="m-att-card-heading">{formatDate(selected.dateKey, 'ddd, D MMMM YYYY')}</h2>
              <p className="m-att-card-sub">{selected.shiftLabel}</p>
            </div>
            <StatusChip {...statusChipForDay(selected)} />
          </div>

          {selected.kind === 'holiday' && selected.holiday ? (
            <div className="m-att-week-note-box">
              <strong>{selected.holiday.name}</strong>
              <span>
                {selected.holiday.isOptional
                  ? 'Optional holiday · Policy rules apply'
                  : 'Office closed · No attendance required'}
              </span>
            </div>
          ) : selected.kind === 'worked' && selected.attendance ? (
            <div className="m-att-week-times">
              <div>
                <span>Check-in</span>
                <strong>{formatTime(selected.attendance.clockInAt)}</strong>
              </div>
              <div>
                <span>Check-out</span>
                <strong>{selected.attendance.clockOutAt ? formatTime(selected.attendance.clockOutAt) : '—:—'}</strong>
              </div>
              <div>
                <span>Total</span>
                <strong>{selected.workingMinutes ? formatDuration(selected.workingMinutes) : '—:—'}</strong>
              </div>
            </div>
          ) : selected.derivedCharge ? (
            <div className="m-att-week-note-box">
              <strong>
                {selected.cellTone === 'sandwich_lop' ? 'Sandwich Sunday (LOP)' : 'Sandwich Sunday (leave)'}
              </strong>
              <span>{selected.derivedCharge.reasonText}</span>
            </div>
          ) : selected.kind === 'leave' && selected.leave ? (
            <div className="m-att-week-note-box">
              <strong>{selected.leave.leaveTypeName || selected.leave.leaveType}</strong>
              <span>{selected.leave.reason || 'Approved / pending leave request'}</span>
            </div>
          ) : (
            <div className="m-att-week-note-box">
              <span>
                {selected.isSunday
                  ? 'Weekly off — Sunday'
                  : selected.isFuture
                    ? 'Upcoming scheduled workday'
                    : 'No attendance record logged for this day'}
              </span>
            </div>
          )}

          <button
            type="button"
            className="m-pill-btn primary"
            onClick={() => onOpenDayView(selected.dateKey)}
          >
            <Eye size={16} aria-hidden="true" />
            <span>View day</span>
          </button>
        </section>
      )}
    </div>
  );
}
