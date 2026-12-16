import { useMemo, useState } from 'react';
import { CalendarHeart, ChevronLeft, ChevronRight } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { PageHeader, StatTile } from '@/components/mobile';
import { type HolidayMap } from '@/lib/attendanceRules';
import type { OfficeConfig } from '@/lib/officeSettings';
import type { WithId } from '@/services/supabase/realtime';
import type { Attendance, Holiday, LeaveRecord, UserProfile } from '@/types';
import { formatDate, type Dayjs } from '@/utils/date';
import {
  buildMobileAttendanceMonthMap,
  normalizeHolidayType,
  type MobileCalendarDayEntry,
} from '../utils/mobileCalendarMap';
import { DayDetailSheet } from './DayDetailSheet';

const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function MobileAttendanceCalendar({
  profile,
  month,
  onChangeMonth,
  today,
  attendanceRows,
  leaveRows,
  holidayRows,
  holidaysMap,
  config,
  balanceAvailable,
  loading,
  error,
  onRetry,
}: {
  profile: UserProfile | null;
  month: Dayjs;
  onChangeMonth: (next: Dayjs) => void;
  today: string;
  attendanceRows: WithId<Attendance>[];
  leaveRows: WithId<LeaveRecord>[];
  holidayRows: WithId<Holiday>[];
  holidaysMap: HolidayMap;
  config: OfficeConfig;
  balanceAvailable: number | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  const [selectedDate, setSelectedDate] = useState<string>(today);
  const [sheetOpen, setSheetOpen] = useState(false);

  const monthKey = month.format('YYYY-MM');

  const model = useMemo(
    () =>
      buildMobileAttendanceMonthMap({
        month: monthKey,
        today,
        joiningDate: profile?.joiningDate,
        attendanceRows,
        leaveRows,
        holidayRows,
        holidaysMap,
        config,
      }),
    [monthKey, today, profile?.joiningDate, attendanceRows, leaveRows, holidayRows, holidaysMap, config],
  );

  const upcomingHolidays = useMemo(
    () =>
      holidayRows
        .filter((h) => h.active !== false && h.date >= today)
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(0, 3),
    [holidayRows, today],
  );

  const selectedEntry = model.byDate.get(selectedDate) ?? null;

  const openDate = (entry: MobileCalendarDayEntry) => {
    setSelectedDate(entry.dateKey);
    setSheetOpen(true);
  };

  return (
    <div className="m-stack">
      <PageHeader title="Attendance" subtitle="IST office time" />

      <div className="m-month-switcher">
        <button
          type="button"
          className="m-icon-pill"
          aria-label="Previous month"
          onClick={() => onChangeMonth(month.subtract(1, 'month'))}
        >
          <ChevronLeft size={18} aria-hidden="true" />
        </button>
        <strong>{month.format('MMMM YYYY')}</strong>
        <button
          type="button"
          className="m-icon-pill"
          aria-label="Next month"
          onClick={() => onChangeMonth(month.add(1, 'month'))}
        >
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="m-grid-2">
        <StatTile label="Present" value={String(model.summary.present)} tone="green" />
        <StatTile label="Late" value={String(model.summary.late)} tone="amber" />
        <StatTile label="Leave" value={String(model.summary.leave)} tone="indigo" />
        <StatTile label="Absent" value={String(model.summary.absent)} tone="red" />
      </div>

      {error && <InlineError message={error} onRetry={onRetry} />}

      {loading ? (
        <div className="m-card">
          <SkeletonRows rows={5} />
        </div>
      ) : (
        <section className="m-card" aria-label={`${month.format('MMMM YYYY')} attendance calendar`}>
          <div className="m-cal-weekdays" aria-hidden="true">
            {WEEKDAY_HEADERS.map((w) => (
              <span key={w}>{w}</span>
            ))}
          </div>

          <div className="m-cal-grid">
            {Array.from({ length: model.leadingEmptyCells }, (_, idx) => (
              <span key={`blank-${idx}`} className="m-cal-blank" aria-hidden="true" />
            ))}

            {model.days.map((day) => {
              const isSelected = day.dateKey === selectedDate;
              return (
                <button
                  key={day.dateKey}
                  type="button"
                  onClick={() => openDate(day)}
                  aria-label={`${formatDate(day.dateKey, 'D MMMM')}${day.summaryLabel ? `, ${day.summaryLabel}` : ''}`}
                  aria-pressed={isSelected}
                  className={[
                    'm-cal-cell',
                    day.tint ? `tint-${day.tint}` : '',
                    day.isSunday ? 'is-sunday' : '',
                    day.isToday ? 'is-today' : '',
                    isSelected ? 'is-selected' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <span className="m-cal-num">{day.dayNumber}</span>
                  <span
                    className={day.dotKind ? `m-cal-dot dot-${day.dotKind}` : 'm-cal-dot is-empty'}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>

          <div className="m-cal-legend" aria-label="Calendar legend">
            <span>
              <i className="m-cal-dot dot-present" aria-hidden="true" /> Present
            </span>
            <span>
              <i className="m-cal-dot dot-late" aria-hidden="true" /> Late
            </span>
            <span>
              <i className="m-cal-dot dot-absent" aria-hidden="true" /> Absent
            </span>
            <span>
              <i className="m-cal-dot dot-approved_leave" aria-hidden="true" /> Approved leave
            </span>
            <span>
              <i className="m-cal-dot dot-pending_leave" aria-hidden="true" /> Pending leave
            </span>
            <span>
              <i className="m-cal-dot dot-gov_holiday" aria-hidden="true" /> Gov holiday
            </span>
            <span>
              <i className="m-cal-dot dot-company_holiday" aria-hidden="true" /> Company holiday
            </span>
          </div>
        </section>
      )}

      <section className="m-card" aria-label="Upcoming holidays">
        <div className="m-card-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <CalendarHeart size={16} aria-hidden="true" style={{ color: 'var(--ta-m-accent)' }} />
            <h2 className="m-card-title">Upcoming holidays</h2>
          </div>
        </div>
        {upcomingHolidays.length === 0 ? (
          <EmptyState text="No upcoming holidays scheduled." />
        ) : (
          <div className="m-stack" style={{ gap: 10 }}>
            {upcomingHolidays.map((h) => {
              const hType = normalizeHolidayType(h.type);
              return (
                <div key={h.date} className="m-row-between">
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 600 }}>{h.name}</div>
                    <div style={{ fontSize: 12, color: 'var(--ta-m-muted)' }}>{formatDate(h.date, 'ddd, D MMM YYYY')}</div>
                  </div>
                  <span className={`m-chip ${hType === 'company' ? 'tone-teal' : 'tone-pink'}`}>
                    {hType === 'company' ? 'Company' : 'Government'}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <DayDetailSheet
        entry={selectedEntry}
        open={sheetOpen && selectedEntry !== null}
        onClose={() => setSheetOpen(false)}
        balanceAvailable={balanceAvailable}
        config={config}
      />
    </div>
  );
}
