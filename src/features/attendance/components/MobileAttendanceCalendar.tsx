import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Calendar,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Landmark,
  Leaf,
  SlidersHorizontal,
  TreePalm,
  XCircle,
} from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { BottomSheet } from '@/components/mobile';
import { type HolidayMap } from '@/lib/attendanceRules';
import type { OfficeConfig } from '@/lib/officeSettings';
import { isDateKey, monthOfKey } from '@/lib/time';
import type { WithId } from '@/services/supabase/realtime';
import type { Attendance, Holiday, LeaveRecord, UserProfile } from '@/types';
import { dayjs, formatDate, type Dayjs } from '@/utils/date';
import {
  buildMobileAttendanceMonthMap,
  normalizeHolidayType,
  type MobileCalendarDayEntry,
} from '../utils/mobileCalendarMap';
import { DayDetailSheet } from './DayDetailSheet';

const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export type CalendarStatusFilter = 'all' | 'present' | 'late' | 'leave' | 'absent' | 'holiday';

const FILTER_OPTIONS: ReadonlyArray<{ id: CalendarStatusFilter; label: string }> = [
  { id: 'all', label: 'All days' },
  { id: 'present', label: 'Present' },
  { id: 'late', label: 'Late' },
  { id: 'leave', label: 'Leave' },
  { id: 'absent', label: 'Absent' },
  { id: 'holiday', label: 'Holidays' },
];

const fmtDayCount = (n: number): string => `${n} ${n === 1 ? 'day' : 'days'}`;

function matchesStatusFilter(day: MobileCalendarDayEntry, filter: CalendarStatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'present') return day.dotKind === 'present' || day.dotKind === 'late';
  if (filter === 'late') return day.dotKind === 'late';
  if (filter === 'leave') return day.kind === 'leave';
  if (filter === 'absent') return day.dotKind === 'absent';
  if (filter === 'holiday') return day.kind === 'holiday';
  return true;
}

function buildDayAriaLabel(day: MobileCalendarDayEntry): string {
  const parts = [formatDate(day.dateKey, 'D MMMM')];
  if (day.isToday) parts.push('today');
  if (day.summaryLabel && !(day.isToday && day.summaryLabel === 'Scheduled')) {
    parts.push(day.summaryLabel.toLowerCase());
  }
  return parts.join(', ');
}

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
  const navigate = useNavigate();
  const [selectedDate, setSelectedDate] = useState<string>(today);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [monthPickerOpen, setMonthPickerOpen] = useState(false);
  const [pickerYear, setPickerYear] = useState<number>(() => month.year());
  const [jumpOpen, setJumpOpen] = useState(false);
  const [jumpDateInput, setJumpDateInput] = useState<string>(today);
  const [filterOpen, setFilterOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<CalendarStatusFilter>('all');
  const [holidaysSheetOpen, setHolidaysSheetOpen] = useState(false);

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
        .sort((a, b) => a.date.localeCompare(b.date)),
    [holidayRows, today],
  );

  const nextHoliday = useMemo(() => {
    const nextInMonth = model.monthHolidays.find((h) => h.date >= today);
    if (nextInMonth) return nextInMonth;
    if (upcomingHolidays.length > 0) return upcomingHolidays[0];
    return model.monthHolidays[0] ?? null;
  }, [model.monthHolidays, today, upcomingHolidays]);

  const selectedEntry = model.byDate.get(selectedDate) ?? null;

  const openDate = (entry: MobileCalendarDayEntry) => {
    setSelectedDate(entry.dateKey);
    setSheetOpen(true);
  };

  const openMonthPicker = () => {
    setPickerYear(month.year());
    setMonthPickerOpen(true);
  };

  const handleJumpToDate = (dateKey: string, openDetails = false) => {
    if (!isDateKey(dateKey)) return;
    const targetMonth = monthOfKey(dateKey);
    if (targetMonth !== monthKey) {
      onChangeMonth(dayjs(`${targetMonth}-01`));
    }
    setSelectedDate(dateKey);
    setJumpDateInput(dateKey);
    setJumpOpen(false);
    if (openDetails) {
      setSheetOpen(true);
    }
  };

  const toggleStatFilter = (next: Exclude<CalendarStatusFilter, 'all' | 'holiday'>) => {
    setStatusFilter((prev) => (prev === next ? 'all' : next));
  };

  const activeFilterLabel =
    statusFilter === 'all' ? null : FILTER_OPTIONS.find((opt) => opt.id === statusFilter)?.label ?? null;

  return (
    <div className="m-att-page">
      <div className="m-att-header-blob" aria-hidden="true" />

      <header className="m-att-header">
        <div className="m-att-header-main">
          <button
            type="button"
            className="m-att-icon-btn"
            aria-label="Back"
            onClick={() => navigate('/employee/dashboard')}
          >
            <ArrowLeft size={18} aria-hidden="true" />
          </button>

          <div className="m-att-header-copy">
            <h1 className="m-att-title">Attendance</h1>
            <p className="m-att-subtitle">Track your daily attendance</p>
          </div>
        </div>

        <div className="m-att-header-actions">
          <button
            type="button"
            className="m-att-icon-btn is-accent"
            aria-label="Jump to date"
            onClick={() => {
              setJumpDateInput(selectedDate || today);
              setJumpOpen(true);
            }}
          >
            <Calendar size={18} aria-hidden="true" />
          </button>

          <button
            type="button"
            className={`m-att-icon-btn ${statusFilter !== 'all' ? 'has-filter' : ''}`}
            aria-label={statusFilter !== 'all' ? `Filter, active: ${activeFilterLabel}` : 'Filter'}
            onClick={() => setFilterOpen(true)}
          >
            <SlidersHorizontal size={18} aria-hidden="true" />
            {statusFilter !== 'all' && <span className="m-att-filter-indicator" aria-hidden="true" />}
          </button>
        </div>
      </header>

      <div className="m-att-month-bar">
        <button
          type="button"
          className="m-att-month-nav"
          aria-label="Previous month"
          onClick={() => onChangeMonth(month.subtract(1, 'month'))}
        >
          <ChevronLeft size={18} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="m-att-month-trigger"
          aria-label={`Selected month ${month.format('MMMM YYYY')}, choose month or year`}
          onClick={openMonthPicker}
        >
          <CalendarDays size={16} className="m-att-month-cal-icon" aria-hidden="true" />
          <span>{month.format('MMMM YYYY')}</span>
          <ChevronDown size={16} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="m-att-month-nav"
          aria-label="Next month"
          onClick={() => onChangeMonth(month.add(1, 'month'))}
        >
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      </div>

      {activeFilterLabel && (
        <div className="m-att-active-filter">
          <span>Showing: {activeFilterLabel}</span>
          <button type="button" onClick={() => setStatusFilter('all')}>
            Clear filter
          </button>
        </div>
      )}

      <div className="m-att-stats-row" role="group" aria-label="Monthly attendance counts">
        <button
          type="button"
          className={`m-att-stat-card tone-present ${statusFilter === 'present' ? 'is-active-filter' : ''}`}
          aria-pressed={statusFilter === 'present'}
          onClick={() => toggleStatFilter('present')}
        >
          <span className="m-att-stat-icon" aria-hidden="true">
            <CheckCircle2 size={14} />
          </span>
          <span className="m-att-stat-label">Present</span>
          <strong className="m-att-stat-value">{model.summary.present}</strong>
          <span className="m-att-stat-bar" aria-hidden="true" />
        </button>

        <button
          type="button"
          className={`m-att-stat-card tone-late ${statusFilter === 'late' ? 'is-active-filter' : ''}`}
          aria-pressed={statusFilter === 'late'}
          onClick={() => toggleStatFilter('late')}
        >
          <span className="m-att-stat-icon" aria-hidden="true">
            <Clock3 size={14} />
          </span>
          <span className="m-att-stat-label">Late</span>
          <strong className="m-att-stat-value">{model.summary.late}</strong>
          <span className="m-att-stat-bar" aria-hidden="true" />
        </button>

        <button
          type="button"
          className={`m-att-stat-card tone-leave ${statusFilter === 'leave' ? 'is-active-filter' : ''}`}
          aria-pressed={statusFilter === 'leave'}
          onClick={() => toggleStatFilter('leave')}
        >
          <span className="m-att-stat-icon" aria-hidden="true">
            <Leaf size={14} />
          </span>
          <span className="m-att-stat-label">Leave</span>
          <strong className="m-att-stat-value">{model.summary.leave}</strong>
          <span className="m-att-stat-bar" aria-hidden="true" />
        </button>

        <button
          type="button"
          className={`m-att-stat-card tone-absent ${statusFilter === 'absent' ? 'is-active-filter' : ''}`}
          aria-pressed={statusFilter === 'absent'}
          onClick={() => toggleStatFilter('absent')}
        >
          <span className="m-att-stat-icon" aria-hidden="true">
            <XCircle size={14} />
          </span>
          <span className="m-att-stat-label">Absent</span>
          <strong className="m-att-stat-value">{model.summary.absent}</strong>
          <span className="m-att-stat-bar" aria-hidden="true" />
        </button>
      </div>

      {error && <InlineError message={error} onRetry={onRetry} />}

      {loading ? (
        <div className="m-att-cal-card">
          <SkeletonRows rows={6} />
        </div>
      ) : (
        <section className="m-att-cal-card" aria-label={`${month.format('MMMM YYYY')} attendance calendar`}>
          <div className="m-att-cal-weekdays" aria-hidden="true">
            {WEEKDAY_HEADERS.map((w, idx) => (
              <span key={w} className={idx >= 5 ? 'is-weekend' : ''}>
                {w}
              </span>
            ))}
          </div>

          <div className="m-att-cal-grid">
            {model.gridCells.map((cell) => {
              if (!cell.inCurrentMonth) {
                return (
                  <span key={cell.dateKey} className="m-att-day-cell is-outside" aria-hidden="true">
                    <span className="m-att-day-num">{cell.dayNumber}</span>
                  </span>
                );
              }

              const isSelected = cell.dateKey === selectedDate;
              const isHoliday = cell.kind === 'holiday' && cell.holiday !== undefined;
              const isDimmed = statusFilter !== 'all' && !matchesStatusFilter(cell, statusFilter);

              return (
                <button
                  key={cell.dateKey}
                  type="button"
                  onClick={() => openDate(cell)}
                  aria-label={buildDayAriaLabel(cell)}
                  aria-pressed={isSelected}
                  className={[
                    'm-att-day-cell',
                    cell.isToday ? 'is-today' : '',
                    !cell.isToday && isHoliday ? 'is-holiday' : '',
                    !cell.isToday && !isHoliday && cell.isSunday ? 'is-sunday' : '',
                    isSelected ? 'is-selected' : '',
                    isDimmed ? 'is-dimmed' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <span className="m-att-day-num">{cell.dayNumber}</span>

                  {cell.isToday ? (
                    <span className="m-att-today-badge" aria-hidden="true">
                      <Check size={9} strokeWidth={3} />
                    </span>
                  ) : isHoliday && cell.holiday ? (
                    <span className="m-att-holiday-icon" aria-hidden="true">
                      {cell.holiday.holidayType === 'company' ? (
                        <TreePalm size={11} strokeWidth={2.2} />
                      ) : (
                        <Landmark size={11} strokeWidth={2.2} />
                      )}
                    </span>
                  ) : (
                    <span
                      className={cell.dotKind ? `m-att-dot dot-${cell.dotKind}` : 'm-att-dot is-empty'}
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}

      <section className="m-att-legend-card" aria-label="Calendar legend">
        <div className="m-att-legend-row">
          <span className="m-att-legend-chip tone-present">
            <i className="m-att-dot dot-present" aria-hidden="true" />
            Present
          </span>
          <span className="m-att-legend-chip tone-late">
            <i className="m-att-dot dot-late" aria-hidden="true" />
            Late
          </span>
          <span className="m-att-legend-chip tone-absent">
            <i className="m-att-dot dot-absent" aria-hidden="true" />
            Absent
          </span>
          <span className="m-att-legend-chip tone-leave">
            <i className="m-att-dot dot-approved_leave" aria-hidden="true" />
            Approved Leave
          </span>
        </div>

        <div className="m-att-legend-row">
          <span className="m-att-legend-chip tone-pending">
            <i className="m-att-dot dot-pending_leave" aria-hidden="true" />
            Pending Leave
          </span>
          <span className="m-att-legend-chip tone-holiday">
            <Landmark size={11} aria-hidden="true" />
            Gov Holiday
          </span>
          <span className="m-att-legend-chip tone-holiday">
            <TreePalm size={11} aria-hidden="true" />
            Company Holiday
          </span>
        </div>
      </section>

      <section className="m-att-summary-card" aria-label="This month summary">
        <div className="m-att-summary-head">
          <h2>This Month Summary</h2>
          <span className="m-att-summary-working">Total Working Days: {model.workingDays}</span>
        </div>

        <div className="m-att-summary-progress-row">
          <div
            className="m-att-summary-track"
            role="progressbar"
            aria-label="Monthly attendance percentage"
            aria-valuenow={model.attendancePct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className="m-att-summary-fill" style={{ width: `${model.attendancePct}%` }} />
          </div>
          <span className="m-att-summary-pct">{model.attendancePct}%</span>
        </div>

        <div className="m-att-summary-panel">
          <div className="m-att-summary-col">
            <span>Present</span>
            <strong>{fmtDayCount(model.summary.present)}</strong>
          </div>
          <div className="m-att-summary-col">
            <span>Late</span>
            <strong>{fmtDayCount(model.summary.late)}</strong>
          </div>
          <div className="m-att-summary-col">
            <span>Leave</span>
            <strong>{fmtDayCount(model.summary.leave)}</strong>
          </div>
          <div className="m-att-summary-col">
            <span>Absent</span>
            <strong>{fmtDayCount(model.summary.absent)}</strong>
          </div>
        </div>
      </section>

      <button
        type="button"
        className="m-att-holidays-card"
        aria-label={`Upcoming Holidays, ${model.monthHolidays.length} holidays this month`}
        onClick={() => setHolidaysSheetOpen(true)}
      >
        <div className="m-att-holidays-main">
          <span className="m-att-holidays-icon" aria-hidden="true">
            <CalendarDays size={18} />
          </span>

          <div className="m-att-holidays-copy">
            <h2>Upcoming Holidays</h2>
            <p>
              {model.monthHolidays.length} {model.monthHolidays.length === 1 ? 'holiday' : 'holidays'} this month
            </p>
          </div>
        </div>

        <div className="m-att-holidays-right">
          {nextHoliday ? (
            <span className="m-att-holiday-pill">
              {formatDate(nextHoliday.date, 'D MMM')} · {nextHoliday.name}
            </span>
          ) : (
            <span className="m-att-holiday-pill is-empty">None scheduled</span>
          )}
          <ChevronRight size={18} className="m-att-holidays-chevron" aria-hidden="true" />
        </div>
      </button>

      <DayDetailSheet
        entry={selectedEntry}
        open={sheetOpen && selectedEntry !== null}
        onClose={() => setSheetOpen(false)}
        balanceAvailable={balanceAvailable}
      />

      <BottomSheet
        open={monthPickerOpen}
        title="Choose month"
        subtitle="Select a month and year"
        onClose={() => setMonthPickerOpen(false)}
      >
        <div className="m-stack">
          <div className="m-att-year-row">
            <button
              type="button"
              className="m-att-year-nav"
              aria-label="Previous year"
              onClick={() => setPickerYear((y) => y - 1)}
            >
              <ChevronLeft size={18} aria-hidden="true" />
            </button>
            <strong>{pickerYear}</strong>
            <button
              type="button"
              className="m-att-year-nav"
              aria-label="Next year"
              onClick={() => setPickerYear((y) => y + 1)}
            >
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </div>

          <div className="m-att-month-grid">
            {MONTH_NAMES.map((label, idx) => {
              const candidateKey = `${pickerYear}-${String(idx + 1).padStart(2, '0')}`;
              const active = candidateKey === monthKey;
              return (
                <button
                  key={label}
                  type="button"
                  className={`m-att-month-option ${active ? 'is-active' : ''}`}
                  onClick={() => {
                    onChangeMonth(dayjs(`${candidateKey}-01`));
                    setMonthPickerOpen(false);
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            className="m-pill-btn"
            onClick={() => {
              onChangeMonth(dayjs(`${monthOfKey(today)}-01`));
              setMonthPickerOpen(false);
            }}
          >
            Jump to current month ({formatDate(today, 'MMM YYYY')})
          </button>
        </div>
      </BottomSheet>

      <BottomSheet
        open={jumpOpen}
        title="Jump to date"
        subtitle="IST office calendar"
        onClose={() => setJumpOpen(false)}
      >
        <form
          className="m-stack"
          onSubmit={(e) => {
            e.preventDefault();
            handleJumpToDate(jumpDateInput, true);
          }}
        >
          <label className="m-field">
            Select date
            <input
              type="date"
              value={jumpDateInput}
              onChange={(e) => setJumpDateInput(e.target.value)}
              required
            />
          </label>
          <div className="m-grid-2">
            <button type="button" className="m-pill-btn" onClick={() => handleJumpToDate(today, false)}>
              Today
            </button>
            <button type="submit" className="m-pill-btn primary">
              View date
            </button>
          </div>
        </form>
      </BottomSheet>

      <BottomSheet
        open={filterOpen}
        title="Filter calendar"
        subtitle="Highlight days by attendance status"
        onClose={() => setFilterOpen(false)}
      >
        <div className="m-att-filter-list">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`m-att-filter-option ${statusFilter === opt.id ? 'is-active' : ''}`}
              onClick={() => {
                setStatusFilter(opt.id);
                setFilterOpen(false);
              }}
            >
              <span>{opt.label}</span>
              {statusFilter === opt.id && <Check size={16} aria-hidden="true" />}
            </button>
          ))}
        </div>
      </BottomSheet>

      <BottomSheet
        open={holidaysSheetOpen}
        title="Holidays"
        subtitle={`${month.format('MMMM YYYY')} & upcoming dates`}
        onClose={() => setHolidaysSheetOpen(false)}
      >
        <div className="m-stack">
          {model.monthHolidays.length === 0 && upcomingHolidays.length === 0 ? (
            <EmptyState text="No holidays scheduled." />
          ) : (
            <div className="m-list-card">
              {(model.monthHolidays.length > 0 ? model.monthHolidays : upcomingHolidays).map((h) => {
                const hType = normalizeHolidayType(h.type);
                return (
                  <div key={`${h.date}-${h.name}`} className="m-list-row">
                    <div className="m-list-row-body">
                      <div className="m-list-row-title">{h.name}</div>
                      <div className="m-list-row-sub">{formatDate(h.date, 'ddd, D MMM YYYY')}</div>
                    </div>
                    <span className={`m-chip ${hType === 'company' ? 'tone-teal' : 'tone-pink'}`}>
                      {hType === 'company' ? 'Company' : 'Government'}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </BottomSheet>
    </div>
  );
}
