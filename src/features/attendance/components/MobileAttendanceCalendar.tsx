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
  Leaf,
  SlidersHorizontal,
  XCircle,
} from 'lucide-react';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { BottomSheet } from '@/components/mobile';
import { type HolidayMap } from '@/lib/attendanceRules';
import type { OfficeConfig } from '@/lib/officeSettings';
import { addDays, isDateKey, monthOfKey } from '@/lib/time';
import type { WithId } from '@/services/supabase/realtime';
import type { Attendance, Holiday, LeaveRecord, TamilCalendarDay, UserProfile } from '@/types';
import { dayjs, formatDate, type Dayjs } from '@/utils/date';
import {
  buildMobileAttendanceDaysList,
  buildMobileAttendanceMonthMap,
  buildMonthTamilBanner,
  currentWeekBounds,
  type CalendarDotKind,
  type MobileCalendarDayEntry,
  type MobileMonthCalendarModel,
} from '../utils/mobileCalendarMap';
import { DayDetailSheet } from './DayDetailSheet';
import { DiyaIcon, HolidayCategoryIcon } from './HolidayIcons';
import { MobileAttendanceDayView } from './MobileAttendanceDayView';
import { MobileAttendanceWeekView } from './MobileAttendanceWeekView';
import { MobileUpcomingHolidaysView } from './MobileUpcomingHolidaysView';

const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export type AttendanceViewMode = 'month' | 'week' | 'day' | 'holidays';
export type CalendarStatusFilter = 'all' | 'present' | 'late' | 'leave' | 'absent' | 'holiday';

const FILTER_OPTIONS: ReadonlyArray<{ id: CalendarStatusFilter; label: string }> = [
  { id: 'all', label: 'All days' },
  { id: 'present', label: 'Present' },
  { id: 'late', label: 'Late' },
  { id: 'leave', label: 'Leave' },
  { id: 'absent', label: 'Absent' },
  { id: 'holiday', label: 'Holidays' },
];

const fmtStatNum = (n: number): string => {
  const clean = Math.round(n * 100) / 100;
  return Number.isInteger(clean) ? String(clean) : String(clean);
};

const fmtDayCount = (n: number): string => {
  const formatted = fmtStatNum(n);
  return `${formatted} ${Math.abs(n) === 1 ? 'day' : 'days'}`;
};

function matchesStatusFilter(day: MobileCalendarDayEntry, filter: CalendarStatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'present') return day.dotKind === 'present' || day.dotKind === 'late';
  if (filter === 'late') return day.dotKind === 'late';
  if (filter === 'leave') return day.kind === 'leave' || day.indicators.includes('pending_leave');
  if (filter === 'absent') return day.dotKind === 'absent' || day.indicators.includes('absent');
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

function formatWeekPillLabel(startKey: string, endKey: string): string {
  const sameMonth = startKey.slice(0, 7) === endKey.slice(0, 7);
  if (sameMonth) {
    return `${Number(startKey.slice(8, 10))} – ${formatDate(endKey, 'D MMMM YYYY')}`;
  }
  const sameYear = startKey.slice(0, 4) === endKey.slice(0, 4);
  if (sameYear) {
    return `${formatDate(startKey, 'D MMM')} – ${formatDate(endKey, 'D MMM YYYY')}`;
  }
  return `${formatDate(startKey, 'D MMM YYYY')} – ${formatDate(endKey, 'D MMM YYYY')}`;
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
  lateAllowance,
  policySummary,
  monthModel: externalMonthModel,
  tamilDaysByDate,
  showTamilCalendar = true,
  loading,
  error,
  onRetry,
  view: controlledView,
  onChangeView: controlledOnChangeView,
  selectedDate: controlledSelectedDate,
  onSelectDate: controlledOnSelectDate,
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
  lateAllowance?: number | null;
  policySummary?: {
    name: string;
    monthlyCredit: number;
    carryForwardEnabled: boolean;
    allowedLateCount?: number;
  } | null;
  monthModel?: MobileMonthCalendarModel;
  tamilDaysByDate?: ReadonlyMap<string, TamilCalendarDay>;
  showTamilCalendar?: boolean;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  view?: AttendanceViewMode;
  onChangeView?: (next: AttendanceViewMode) => void;
  selectedDate?: string;
  onSelectDate?: (dateKey: string) => void;
}) {
  const navigate = useNavigate();
  const [uncontrolledView, setUncontrolledView] = useState<AttendanceViewMode>('month');
  const [previousView, setPreviousView] = useState<'month' | 'week' | 'day'>('month');
  const [uncontrolledSelectedDate, setUncontrolledSelectedDate] = useState<string>(today);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetCorrectionMode, setSheetCorrectionMode] = useState(false);
  const [monthPickerOpen, setMonthPickerOpen] = useState(false);
  const [pickerYear, setPickerYear] = useState<number>(() => month.year());
  const [jumpOpen, setJumpOpen] = useState(false);
  const [jumpDateInput, setJumpDateInput] = useState<string>(today);
  const [filterOpen, setFilterOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<CalendarStatusFilter>('all');

  const view = controlledView ?? uncontrolledView;
  const selectedDate = controlledSelectedDate ?? uncontrolledSelectedDate;
  const setView = (next: AttendanceViewMode) => {
    if (view === 'month' || view === 'week' || view === 'day') {
      if (next === 'holidays') setPreviousView(view);
    }
    if (controlledOnChangeView) controlledOnChangeView(next);
    else setUncontrolledView(next);
  };
  const setSelectedDate = (dateKey: string) => {
    if (controlledOnSelectDate) controlledOnSelectDate(dateKey);
    else setUncontrolledSelectedDate(dateKey);
  };

  const monthKey = month.format('YYYY-MM');
  const resolvedLateAllowance =
    lateAllowance !== undefined ? lateAllowance : (policySummary?.allowedLateCount ?? null);

  const model = useMemo(() => {
    if (externalMonthModel && externalMonthModel.monthKey === monthKey) {
      return externalMonthModel;
    }
    return buildMobileAttendanceMonthMap({
      month: monthKey,
      today,
      joiningDate: profile?.joiningDate,
      attendanceRows,
      leaveRows,
      holidayRows,
      holidaysMap,
      config,
    });
  }, [
    externalMonthModel,
    monthKey,
    today,
    profile?.joiningDate,
    attendanceRows,
    leaveRows,
    holidayRows,
    holidaysMap,
    config,
  ]);

  const weekBounds = useMemo(() => currentWeekBounds(selectedDate), [selectedDate]);

  const weekDays = useMemo(
    () =>
      buildMobileAttendanceDaysList({
        dates: weekBounds.keys,
        today,
        joiningDate: profile?.joiningDate,
        attendanceRows,
        leaveRows,
        holidayRows,
        holidaysMap,
        config,
      }),
    [weekBounds.keys, today, profile?.joiningDate, attendanceRows, leaveRows, holidayRows, holidaysMap, config],
  );

  const dayViewEntry = useMemo(() => {
    const fromMonth = model.byDate.get(selectedDate);
    if (fromMonth) return fromMonth;
    return buildMobileAttendanceDaysList({
      dates: [selectedDate],
      today,
      joiningDate: profile?.joiningDate,
      attendanceRows,
      leaveRows,
      holidayRows,
      holidaysMap,
      config,
    })[0];
  }, [model.byDate, selectedDate, today, profile?.joiningDate, attendanceRows, leaveRows, holidayRows, holidaysMap, config]);

  const upcomingHolidays = useMemo(
    () =>
      holidayRows
        .filter(
          (h) =>
            h.active !== false &&
            h.approvalStatus !== 'pending' &&
            h.approvalStatus !== 'rejected' &&
            h.date >= today,
        )
        .sort((a, b) => a.date.localeCompare(b.date)),
    [holidayRows, today],
  );

  const nextHoliday = useMemo(() => {
    const nextInMonth = model.monthHolidays.find((h) => h.date >= today);
    if (nextInMonth) return nextInMonth;
    if (upcomingHolidays.length > 0) return upcomingHolidays[0];
    return model.monthHolidays[0] ?? null;
  }, [model.monthHolidays, today, upcomingHolidays]);

  const selectedEntry = useMemo(() => {
    const fromMonth = model.byDate.get(selectedDate);
    if (fromMonth) return fromMonth;
    return dayViewEntry ?? null;
  }, [model.byDate, selectedDate, dayViewEntry]);

  const syncDateAndMonth = (nextDateKey: string) => {
    setSelectedDate(nextDateKey);
    const nextMonthKey = monthOfKey(nextDateKey);
    if (nextMonthKey !== monthKey) {
      onChangeMonth(dayjs(`${nextMonthKey}-01`));
    }
  };

  const openMonthDate = (entry: MobileCalendarDayEntry) => {
    setSelectedDate(entry.dateKey);
    // Dates after today only open if they are a holiday; future non-holidays do not open attendance details.
    if (entry.isFuture && entry.kind !== 'holiday') {
      return;
    }
    setSheetCorrectionMode(false);
    setSheetOpen(true);
  };

  const openDayDetail = (entry: MobileCalendarDayEntry, correction = false) => {
    syncDateAndMonth(entry.dateKey);
    setSheetCorrectionMode(correction);
    setSheetOpen(true);
  };

  const handleShiftPeriod = (delta: number) => {
    if (view === 'week') {
      const nextDate = addDays(selectedDate, delta * 7);
      syncDateAndMonth(nextDate);
      return;
    }
    if (view === 'day') {
      const nextDate = addDays(selectedDate, delta);
      syncDateAndMonth(nextDate);
      return;
    }
    const nextMonth = month.add(delta, 'month');
    onChangeMonth(nextMonth);
    const targetMonthKey = nextMonth.format('YYYY-MM');
    if (monthOfKey(selectedDate) !== targetMonthKey) {
      setSelectedDate(targetMonthKey === monthOfKey(today) ? today : `${targetMonthKey}-01`);
    }
  };

  const handleJumpToDate = (dateKey: string) => {
    if (!isDateKey(dateKey)) return;
    syncDateAndMonth(dateKey);
    setJumpDateInput(dateKey);
    setJumpOpen(false);
  };

  const toggleStatFilter = (next: Exclude<CalendarStatusFilter, 'all' | 'holiday'>) => {
    setStatusFilter((prev) => (prev === next ? 'all' : next));
  };

  const activeFilterLabel =
    statusFilter === 'all' ? null : FILTER_OPTIONS.find((opt) => opt.id === statusFilter)?.label ?? null;

  const tamilMonthBanner = useMemo(
    () => (showTamilCalendar ? buildMonthTamilBanner(monthKey, tamilDaysByDate) : null),
    [showTamilCalendar, monthKey, tamilDaysByDate],
  );
  const selectedTamilDay = showTamilCalendar ? (tamilDaysByDate?.get(selectedDate) ?? null) : null;

  if (view === 'holidays') {
    return (
      <>
        <MobileUpcomingHolidaysView
          holidays={holidayRows}
          today={today}
          loading={loading}
          error={error}
          onRetry={onRetry}
          onBack={() => setView(previousView)}
          onSelectHolidayDate={(dateKey) => {
            syncDateAndMonth(dateKey);
            setView('day');
          }}
        />
        <DayDetailSheet
          entry={selectedEntry}
          open={sheetOpen && selectedEntry !== null}
          onClose={() => {
            setSheetOpen(false);
            setSheetCorrectionMode(false);
          }}
          balanceAvailable={balanceAvailable}
          policySummary={policySummary}
          openInCorrectionMode={sheetCorrectionMode}
          tamilDay={selectedTamilDay}
          showTamilCalendar={showTamilCalendar}
        />
      </>
    );
  }

  const periodLabel =
    view === 'week'
      ? formatWeekPillLabel(weekBounds.startKey, weekBounds.endKey)
      : month.format('MMMM YYYY');

  const dotClass = (dot: CalendarDotKind): string => {
    if (dot === 'gov_holiday') return 'dot-gov_holiday';
    if (dot === 'company_holiday') return 'dot-company_holiday';
    if (dot === 'optional_holiday') return 'dot-optional_holiday';
    return `dot-${dot}`;
  };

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
          aria-label={view === 'week' ? 'Previous week' : view === 'day' ? 'Previous day' : 'Previous month'}
          onClick={() => handleShiftPeriod(-1)}
        >
          <ChevronLeft size={18} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="m-att-month-trigger"
          aria-label={`Selected period ${periodLabel}, choose month or year`}
          onClick={() => {
            setPickerYear(month.year());
            setMonthPickerOpen(true);
          }}
        >
          <CalendarDays size={16} className="m-att-month-cal-icon" aria-hidden="true" />
          <span>{periodLabel}</span>
          <ChevronDown size={16} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="m-att-month-nav"
          aria-label={view === 'week' ? 'Next week' : view === 'day' ? 'Next day' : 'Next month'}
          onClick={() => handleShiftPeriod(1)}
        >
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="m-att-view-tabs" role="tablist" aria-label="Attendance calendar view">
        {(['month', 'week', 'day'] as const).map((tab) => {
          const active = view === tab;
          const label = tab === 'month' ? 'Month' : tab === 'week' ? 'Week' : 'Day';
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={active}
              className={`m-att-view-tab ${active ? 'is-active' : ''}`}
              onClick={() => setView(tab)}
            >
              {label}
            </button>
          );
        })}
      </div>

      {activeFilterLabel && (
        <div className="m-att-active-filter">
          <span>Showing: {activeFilterLabel}</span>
          <button type="button" onClick={() => setStatusFilter('all')}>
            Clear filter
          </button>
        </div>
      )}

      {error && <InlineError message={error} onRetry={onRetry} />}

      {view === 'month' && (
        <>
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
              <span className="m-att-stat-metric">
                <strong className="m-att-stat-value">{fmtStatNum(model.summary.present)}</strong>
                <span className="m-att-stat-total"> /{fmtStatNum(model.workingDays)}</span>
              </span>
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
              <span className="m-att-stat-metric">
                <strong className="m-att-stat-value">{fmtStatNum(model.summary.late)}</strong>
                <span className="m-att-stat-total">
                  {` /${resolvedLateAllowance === null ? '—' : fmtStatNum(resolvedLateAllowance)}`}
                </span>
              </span>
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
              <span className="m-att-stat-metric">
                <strong className="m-att-stat-value">{fmtStatNum(model.summary.leave)}</strong>
                <span className="m-att-stat-total">
                  {` /${balanceAvailable === null ? '—' : fmtStatNum(balanceAvailable)}`}
                </span>
              </span>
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
              <span className="m-att-stat-metric">
                <strong className="m-att-stat-value">{fmtStatNum(model.summary.absent)}</strong>
                <span className="m-att-stat-total"> /{fmtStatNum(model.workingDays)}</span>
              </span>
              <span className="m-att-stat-bar" aria-hidden="true" />
            </button>
          </div>

          {loading ? (
            <div className="m-att-cal-card">
              <SkeletonRows rows={6} />
            </div>
          ) : (
            <section className="m-att-cal-card" aria-label={`${month.format('MMMM YYYY')} attendance calendar`}>
              {tamilMonthBanner && (
                <div className="m-att-tamil-bar">
                  <span className="ta-tamil-text">{tamilMonthBanner.leftLabel}</span>
                  <strong>{tamilMonthBanner.rightLabel}</strong>
                </div>
              )}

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
                  const holidayKindClass =
                    isHoliday && cell.holiday
                      ? cell.holiday.holidayType === 'company'
                        ? 'is-holiday-company'
                        : cell.holiday.holidayType === 'optional'
                          ? 'is-holiday-optional'
                          : 'is-holiday-gov'
                      : '';
                  const halfDayClass =
                    !cell.isToday && !isHoliday && cell.halfDayVisual
                      ? cell.halfDayVisual === 'late_and_half'
                        ? 'is-late-half-day'
                        : cell.halfDayVisual === 'pending_half'
                          ? 'is-pending-half-day'
                          : 'is-half-day'
                      : '';
                  const isDimmed = statusFilter !== 'all' && !matchesStatusFilter(cell, statusFilter);
                  const dotIndicators = cell.isFuture
                    ? []
                    : cell.indicators.filter(
                        (d) => d !== 'gov_holiday' && d !== 'company_holiday' && d !== 'optional_holiday',
                      );

                  return (
                    <button
                      key={cell.dateKey}
                      type="button"
                      onClick={() => openMonthDate(cell)}
                      aria-label={buildDayAriaLabel(cell)}
                      aria-pressed={isSelected}
                      className={[
                        'm-att-day-cell',
                        cell.isToday ? 'is-today' : '',
                        !cell.isToday && isHoliday ? `is-holiday ${holidayKindClass}` : '',
                        halfDayClass,
                        !cell.isToday && !isHoliday && !halfDayClass && cell.isSunday ? 'is-sunday' : '',
                        isSelected ? 'is-selected' : '',
                        isDimmed ? 'is-dimmed' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      {cell.halfDayVisual && !cell.isToday && !isHoliday && (
                        <span className="m-att-half-badge" aria-hidden="true">
                          1/2
                        </span>
                      )}
                      <span className="m-att-day-num">{cell.dayNumber}</span>

                      {cell.isToday ? (
                        <span className="m-att-today-badge" aria-hidden="true">
                          <Check size={9} strokeWidth={3} />
                        </span>
                      ) : isHoliday && cell.holiday ? (
                        <span className="m-att-holiday-indicators" aria-hidden="true">
                          <span className="m-att-holiday-icon">
                            <HolidayCategoryIcon kind={cell.holiday.holidayType} size={11} />
                          </span>
                          {!cell.isFuture && cell.attendance && (
                            <span
                              className={`m-att-dot ${cell.isLate ? 'dot-late' : 'dot-present'}`}
                            />
                          )}
                        </span>
                      ) : dotIndicators.length > 0 ? (
                        <span className="m-att-dots-row" aria-hidden="true">
                          {dotIndicators.slice(0, 3).map((dot) => (
                            <span key={dot} className={`m-att-dot ${dotClass(dot)}`} />
                          ))}
                        </span>
                      ) : (
                        <span className="m-att-dot is-empty" aria-hidden="true" />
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
              <span className="m-att-legend-chip tone-gov-holiday">
                <HolidayCategoryIcon kind="government" size={11} />
                Govt. Holiday
              </span>
              <span className="m-att-legend-chip tone-holiday">
                <HolidayCategoryIcon kind="company" size={11} />
                Company Holiday
              </span>
            </div>

            <div className="m-att-legend-row">
              <span className="m-att-legend-chip tone-half-day">
                <i className="m-att-swatch is-half-day" aria-hidden="true" />
                Half day leave
              </span>
              <span className="m-att-legend-chip tone-late-half">
                <i className="m-att-swatch is-late-half-day" aria-hidden="true" />
                Late + half day
              </span>
              <span className="m-att-legend-chip tone-festival">
                <DiyaIcon size={11} />
                Festival / Optional Holiday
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
            aria-label={`Upcoming Holidays, ${model.monthHolidays.length} holidays in this month`}
            onClick={() => setView('holidays')}
          >
            <div className="m-att-holidays-main">
              <span className="m-att-holidays-icon" aria-hidden="true">
                <CalendarDays size={18} />
              </span>

              <div className="m-att-holidays-copy">
                <h2>Upcoming Holidays</h2>
                <p>
                  {model.monthHolidays.length} {model.monthHolidays.length === 1 ? 'holiday' : 'holidays'} in this
                  month
                </p>
              </div>
            </div>

            <div className="m-att-holidays-right">
              {nextHoliday ? (
                <span className="m-att-holiday-pill">
                  {formatDate(nextHoliday.date, 'D MMM')} · {nextHoliday.name}
                </span>
              ) : (
                <span className="m-att-holiday-pill is-empty">View all</span>
              )}
              <ChevronRight size={18} className="m-att-holidays-chevron" aria-hidden="true" />
            </div>
          </button>
        </>
      )}

      {view === 'week' && (
        loading ? (
          <div className="m-att-cal-card">
            <SkeletonRows rows={4} />
          </div>
        ) : (
          <MobileAttendanceWeekView
            days={weekDays}
            selectedDate={selectedDate}
            onSelectDate={syncDateAndMonth}
            onShiftWeek={(delta) => handleShiftPeriod(delta)}
            onOpenDayView={(dateKey) => {
              syncDateAndMonth(dateKey);
              setView('day');
            }}
          />
        )
      )}

      {view === 'day' && (
        loading ? (
          <div className="m-att-cal-card">
            <SkeletonRows rows={4} />
          </div>
        ) : dayViewEntry ? (
          <MobileAttendanceDayView
            entry={dayViewEntry}
            employeeName={profile?.name ?? 'Employee'}
            today={today}
            config={config}
            policySummary={policySummary}
            tamilDay={selectedTamilDay}
            showTamilCalendar={showTamilCalendar}
            onShiftDay={(delta) => handleShiftPeriod(delta)}
            onJumpToday={() => syncDateAndMonth(today)}
            onViewDetails={(entry) => openDayDetail(entry, false)}
            onRequestCorrection={(entry) => openDayDetail(entry, true)}
            onViewHolidayInfo={() => setView('holidays')}
          />
        ) : null
      )}

      <DayDetailSheet
        entry={selectedEntry}
        open={sheetOpen && selectedEntry !== null}
        onClose={() => {
          setSheetOpen(false);
          setSheetCorrectionMode(false);
        }}
        balanceAvailable={balanceAvailable}
        policySummary={policySummary}
        openInCorrectionMode={sheetCorrectionMode}
        tamilDay={selectedTamilDay}
        showTamilCalendar={showTamilCalendar}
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
                    setSelectedDate(
                      candidateKey === monthOfKey(today) ? today : `${candidateKey}-01`,
                    );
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
              syncDateAndMonth(today);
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
            handleJumpToDate(jumpDateInput);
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
            <button type="button" className="m-pill-btn" onClick={() => handleJumpToDate(today)}>
              Today
            </button>
            <button type="submit" className="m-pill-btn primary">
              Go to date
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
    </div>
  );
}
