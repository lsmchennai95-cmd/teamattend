import { useId, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Calendar,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock3,
  Leaf,
  X,
  XCircle,
} from 'lucide-react';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { BottomSheet } from '@/components/mobile';
import { isShiftRuleActive, type HolidayMap } from '@/lib/attendanceRules';
import type { OfficeConfig } from '@/lib/officeSettings';
import { addDays, isDateKey, monthOfKey } from '@/lib/time';
import { formatAttendanceSummaryCards } from '@/lib/traineeLeave';
import type { WithId } from '@/services/supabase/realtime';
import type { Attendance, DerivedLeaveDay, Holiday, LeaveRecord, TamilCalendarDay, UserProfile } from '@/types';
import { dayjs, formatDate, type Dayjs } from '@/utils/date';
import {
  buildMobileAttendanceDaysList,
  buildMobileAttendanceMonthMap,
  buildMonthTamilBanner,
  currentWeekBounds,
  getCalendarCellMarker,
  getCalendarCellPresentation,
  type CalendarCellTone,
  type MobileCalendarDayEntry,
  type MobileMonthCalendarModel,
} from '../utils/mobileCalendarMap';
import { DayDetailSheet } from './DayDetailSheet';
import { MobileAttendanceDayView } from './MobileAttendanceDayView';
import { MobileAttendanceWeekView } from './MobileAttendanceWeekView';
import { MobileUpcomingHolidaysView } from './MobileUpcomingHolidaysView';

const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export type AttendanceViewMode = 'month' | 'week' | 'day' | 'holidays';
export type CalendarStatusFilter = 'all' | 'present' | 'late' | 'leave' | 'lop' | 'holiday';

const FILTER_LABELS: Record<Exclude<CalendarStatusFilter, 'all'>, string> = {
  present: 'Present',
  late: 'Late',
  leave: 'Leave',
  lop: 'LOP',
  holiday: 'Holidays',
};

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
  if (filter === 'present') {
    return (
      day.cellTone === 'present' ||
      day.cellTone === 'late' ||
      day.cellTone === 'half_day' ||
      day.cellTone === 'half_day_lop' ||
      day.cellTone === 'late_half_day' ||
      day.cellTone === 'half_day_present' ||
      day.dotKind === 'present' ||
      day.dotKind === 'late'
    );
  }
  if (filter === 'late') {
    return day.cellTone === 'late' || day.cellTone === 'late_half_day' || day.dotKind === 'late';
  }
  if (filter === 'leave') {
    return (
      day.cellTone === 'leave' ||
      day.cellTone === 'absent_leave' ||
      day.cellTone === 'sandwich_leave' ||
      day.cellTone === 'holiday_sandwich_leave' ||
      Boolean(day.derivedCharge && day.derivedCharge.paidPortion > 0) ||
      day.cellTone === 'pending_leave' ||
      day.cellTone === 'half_day' ||
      day.cellTone === 'late_half_day' ||
      day.kind === 'leave' ||
      day.indicators.includes('pending_leave')
    );
  }
  if (filter === 'lop') {
    return (
      day.isLopDay ||
      day.cellTone === 'lop' ||
      day.cellTone === 'absent_lop' ||
      day.cellTone === 'half_day_lop' ||
      day.cellTone === 'sandwich_lop' ||
      day.cellTone === 'holiday_sandwich_lop' ||
      Boolean(day.derivedCharge && day.derivedCharge.lopPortion > 0)
    );
  }
  if (filter === 'holiday') {
    return (
      day.cellTone === 'holiday' ||
      day.cellTone === 'holiday_sandwich_leave' ||
      day.cellTone === 'holiday_sandwich_lop' ||
      day.kind === 'holiday'
    );
  }
  return true;
}

const CELL_TONE_ARIA: Record<CalendarCellTone, string> = {
  holiday: 'Holiday',
  lop: 'LOP',
  absent_leave: 'Absent counted as leave',
  absent_lop: 'Absent counted as LOP',
  sandwich_leave: 'Sandwich Sunday (leave)',
  sandwich_lop: 'Sandwich Sunday (LOP)',
  holiday_sandwich_leave: 'Holiday sandwich (leave)',
  holiday_sandwich_lop: 'Holiday sandwich (LOP)',
  leave: 'Leave',
  pending_leave: 'Pending leave',
  late_half_day: 'Late + half day leave',
  half_day: 'Half day',
  half_day_lop: 'Half LOP',
  half_day_present: 'Half day',
  needs_review: 'Needs review',
  late: 'Late',
  present: 'Present',
  absent: 'Absent counted as leave',
  sunday: 'Weekly off',
  future: 'Scheduled',
};

function buildDayAriaLabel(day: MobileCalendarDayEntry): string {
  const parts = [formatDate(day.dateKey, 'D MMMM')];
  if (day.isToday) parts.push('Today');
  if (day.isSunday && day.cellTone !== 'sunday') parts.push('Sunday');
  if (day.cellTone === 'holiday' && day.holiday?.name) {
    parts.push(`Holiday (${day.holiday.name})`);
  } else {
    parts.push(CELL_TONE_ARIA[day.cellTone]);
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

export interface AttendanceLegendItem {
  swatchClass: string;
  label: string;
}

export const ATTENDANCE_LEGEND_ITEMS: readonly AttendanceLegendItem[] = [
  { swatchClass: 'sq-present', label: 'Present' },
  { swatchClass: 'sq-late', label: 'Late' },
  { swatchClass: 'sq-leave', label: 'Leave' },
  { swatchClass: 'sq-half-day', label: 'Half day' },
  { swatchClass: 'sq-half-day-lop', label: 'Half LOP' },
  { swatchClass: 'sq-late-half-day', label: 'Late + half day leave' },
  { swatchClass: 'sq-needs-review', label: 'Needs review' },
  { swatchClass: 'sq-lop', label: 'LOP' },
  { swatchClass: 'sq-holiday', label: 'Holiday' },
  { swatchClass: 'sq-sunday', label: 'Sunday (off)' },
  { swatchClass: 'sq-sandwich-leave', label: 'Sandwich Sunday (leave)' },
  { swatchClass: 'sq-sandwich-lop', label: 'Sandwich Sunday (LOP)' },
  { swatchClass: 'sq-holiday-sandwich-leave', label: 'Holiday sandwich (leave)' },
  { swatchClass: 'sq-holiday-sandwich-lop', label: 'Holiday sandwich (LOP)' },
  { swatchClass: 'sq-today', label: 'Today (ring)' },
] as const;

export const ATTENDANCE_LEGEND_PRIMARY_COUNT = 2;

export function AttendanceCalendarLegend({
  initialExpanded = false,
}: {
  initialExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(initialExpanded);
  const legendListId = useId();
  const primaryItems = ATTENDANCE_LEGEND_ITEMS.slice(0, ATTENDANCE_LEGEND_PRIMARY_COUNT);
  const extraItems = ATTENDANCE_LEGEND_ITEMS.slice(ATTENDANCE_LEGEND_PRIMARY_COUNT);

  return (
    <section className="m-att-legend-card" aria-label="Calendar legend">
      <div id={legendListId} className="m-att-legend-list">
        <div className="m-att-legend-grid">
          {primaryItems.map((item) => (
            <span key={item.swatchClass} className="m-att-legend-item">
              <i className={`m-att-legend-sq ${item.swatchClass}`} aria-hidden="true" />
              <span>{item.label}</span>
            </span>
          ))}
        </div>

        <div
          className={`m-att-legend-collapse ${expanded ? 'is-expanded' : ''}`}
          aria-hidden={!expanded}
        >
          <div className="m-att-legend-collapse-inner">
            <div className="m-att-legend-grid m-att-legend-extra-grid">
              {extraItems.map((item) => (
                <span key={item.swatchClass} className="m-att-legend-item">
                  <i className={`m-att-legend-sq ${item.swatchClass}`} aria-hidden="true" />
                  <span>{item.label}</span>
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="m-att-legend-divider" role="separator" />

      <button
        type="button"
        className="m-att-legend-toggle"
        aria-expanded={expanded}
        aria-controls={legendListId}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <span>{expanded ? 'See less' : 'See more'}</span>
        {expanded ? (
          <ChevronUp size={16} aria-hidden="true" />
        ) : (
          <ChevronDown size={16} aria-hidden="true" />
        )}
      </button>
    </section>
  );
}

export function MobileAttendanceCalendar({
  profile,
  month,
  onChangeMonth,
  today,
  attendanceRows,
  leaveRows,
  allLeaveRows,
  derivedDays = [],
  nonCountingLeaveTypeIds,
  holidayRows,
  holidaysMap,
  config,
  balanceAvailable,
  leaveUsed,
  leaveEarned,
  earnedBalanceForLop,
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
  allLeaveRows?: WithId<LeaveRecord>[];
  derivedDays?: WithId<DerivedLeaveDay>[];
  nonCountingLeaveTypeIds?: ReadonlySet<string>;
  holidayRows: WithId<Holiday>[];
  holidaysMap: HolidayMap;
  config: OfficeConfig;
  balanceAvailable: number | null;
  leaveUsed?: number | null;
  leaveEarned?: number | null;
  earnedBalanceForLop?: number | null;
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
      allLeaveRows,
      derivedDays,
      earnedBalance: earnedBalanceForLop ?? leaveEarned ?? balanceAvailable,
      nonCountingLeaveTypeIds,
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
    allLeaveRows,
    derivedDays,
    earnedBalanceForLop,
    leaveEarned,
    balanceAvailable,
    nonCountingLeaveTypeIds,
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
        allLeaveRows,
        derivedDays,
        earnedBalance: earnedBalanceForLop ?? leaveEarned ?? balanceAvailable,
        nonCountingLeaveTypeIds,
        holidayRows,
        holidaysMap,
        config,
      }),
    [
      weekBounds.keys,
      today,
      profile?.joiningDate,
      attendanceRows,
      leaveRows,
      allLeaveRows,
      derivedDays,
      earnedBalanceForLop,
      leaveEarned,
      balanceAvailable,
      nonCountingLeaveTypeIds,
      holidayRows,
      holidaysMap,
      config,
    ],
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
      allLeaveRows,
      derivedDays,
      earnedBalance: earnedBalanceForLop ?? leaveEarned ?? balanceAvailable,
      nonCountingLeaveTypeIds,
      holidayRows,
      holidaysMap,
      config,
    })[0];
  }, [
    model.byDate,
    selectedDate,
    today,
    profile?.joiningDate,
    attendanceRows,
    leaveRows,
    allLeaveRows,
    derivedDays,
    earnedBalanceForLop,
    leaveEarned,
    balanceAvailable,
    nonCountingLeaveTypeIds,
    holidayRows,
    holidaysMap,
    config,
  ]);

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
    // Future dates open when they are a holiday, carry an applied leave, or carry a Sunday sandwich charge.
    if (entry.isFuture && entry.kind !== 'holiday' && entry.kind !== 'leave' && !entry.derivedCharge) {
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

  const activeFilterLabel = statusFilter === 'all' ? null : FILTER_LABELS[statusFilter];
  const matchingCount = useMemo(() => {
    if (statusFilter === 'all') return 0;
    return model.days.filter((d) => matchesStatusFilter(d, statusFilter)).length;
  }, [model.days, statusFilter]);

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

  const cardsDisplay = formatAttendanceSummaryCards({
    used: leaveUsed ?? null,
    earned: leaveEarned ?? null,
    lopDays: model.lopDays,
  });

  const periodLabel =
    view === 'week'
      ? formatWeekPillLabel(weekBounds.startKey, weekBounds.endKey)
      : month.format('MMMM YYYY');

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

      {error && <InlineError message={error} onRetry={onRetry} />}

      {view === 'month' && (
        <>
          <div className="m-att-stats-row" role="group" aria-label="Monthly attendance counts">
            <button
              type="button"
              className={`m-att-stat-card tone-present ${statusFilter === 'present' ? 'is-active-filter' : statusFilter !== 'all' ? 'is-dimmed-card' : ''}`}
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
              className={`m-att-stat-card tone-late ${statusFilter === 'late' ? 'is-active-filter' : statusFilter !== 'all' ? 'is-dimmed-card' : ''}`}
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
              className={`m-att-stat-card tone-leave ${statusFilter === 'leave' ? 'is-active-filter' : statusFilter !== 'all' ? 'is-dimmed-card' : ''}`}
              aria-pressed={statusFilter === 'leave'}
              onClick={() => toggleStatFilter('leave')}
            >
              <span className="m-att-stat-icon" aria-hidden="true">
                <Leaf size={14} />
              </span>
              <span className="m-att-stat-label">Leave</span>
              <span className="m-att-stat-metric" data-testid="att-card-leave-metric">
                <strong className="m-att-stat-value">{cardsDisplay.leaveUsedText}</strong>
                <span className="m-att-stat-total">/{cardsDisplay.leaveEarnedText}</span>
              </span>
              <span className="m-att-stat-bar" aria-hidden="true" />
            </button>

            <button
              type="button"
              className={`m-att-stat-card tone-lop ${statusFilter === 'lop' ? 'is-active-filter' : statusFilter !== 'all' ? 'is-dimmed-card' : ''}`}
              aria-pressed={statusFilter === 'lop'}
              onClick={() => toggleStatFilter('lop')}
            >
              <span className="m-att-stat-icon" aria-hidden="true">
                <XCircle size={14} />
              </span>
              <span className="m-att-stat-label">LOP</span>
              <span className="m-att-stat-metric" data-testid="att-card-lop-metric">
                <strong className="m-att-stat-value">{cardsDisplay.lopText}</strong>
              </span>
              <span className="m-att-stat-bar" aria-hidden="true" />
            </button>
          </div>

          {activeFilterLabel && (
            <div className="m-att-filter-chip-row">
              <button
                type="button"
                className={`m-att-filter-chip tone-${statusFilter}`}
                data-testid="att-active-filter-chip"
                onClick={() => setStatusFilter('all')}
                aria-label={`Clear filter Showing ${activeFilterLabel}, ${matchingCount} ${matchingCount === 1 ? 'day' : 'days'}`}
              >
                <span>
                  Showing: {activeFilterLabel} · {matchingCount} {matchingCount === 1 ? 'day' : 'days'}
                </span>
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          )}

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
                  <span
                    key={w}
                    className={idx === 6 ? 'is-sun' : idx === 5 ? 'is-weekend' : ''}
                  >
                    {w}
                  </span>
                ))}
              </div>

              <div className="m-att-cal-grid">
                {model.gridCells.map((cell) => {
                  const pres = getCalendarCellPresentation(cell);
                  const marker = getCalendarCellMarker(cell);
                  if (pres.isOutside || !cell.inCurrentMonth) {
                    return (
                      <span key={cell.dateKey} className="m-att-day-cell is-outside" aria-hidden="true">
                        <span className="m-att-day-num">{cell.dayNumber}</span>
                      </span>
                    );
                  }

                  const isSelected = cell.dateKey === selectedDate;
                  const isDimmed = statusFilter !== 'all' && !matchesStatusFilter(cell, statusFilter);
                  const isHalfCell =
                    isShiftRuleActive(cell.dateKey, config) &&
                    (cell.cellTone === 'half_day' ||
                      cell.cellTone === 'half_day_lop' ||
                      cell.cellTone === 'late_half_day' ||
                      cell.cellTone === 'half_day_present');

                  return (
                    <button
                      key={cell.dateKey}
                      type="button"
                      onClick={() => openMonthDate(cell)}
                      aria-label={buildDayAriaLabel(cell)}
                      aria-pressed={isSelected}
                      data-cell-tone={cell.cellTone}
                      className={[
                        'm-att-day-cell',
                        pres.toneClass,
                        marker ? 'has-sun-marker' : '',
                        isHalfCell ? 'has-half-marker' : '',
                        cell.isToday ? 'is-today' : '',
                        isSelected ? 'is-selected' : '',
                        isDimmed ? 'is-dimmed' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      <span className="m-att-day-num">{cell.dayNumber}</span>
                      {isHalfCell && !marker && (
                        <span className="m-att-half-marker" aria-hidden="true">
                          ½
                        </span>
                      )}
                      {marker && (
                        <span className="m-att-sun-marker" aria-hidden="true">
                          {marker}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {!loading && model.halfDayDates && model.halfDayDates.length > 0 && (
            <div className="m-att-half-note" role="note" data-testid="att-half-day-note">
              <strong>
                {model.halfDayDates.length}{' '}
                {model.halfDayDates.length === 1 ? 'half day' : 'half days'} this month
              </strong>
              {' · '}
              {model.halfDayDates
                .map((d) => formatDate(d, 'D MMM'))
                .join(model.halfDayDates.length === 2 ? ' and ' : ', ')}
              {' · '}0.5 leave each from your leave balance
            </div>
          )}

          <AttendanceCalendarLegend />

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
                <span>{config.autoHalfDayCutoverDate ? 'LOP' : 'Absent'}</span>
                <strong>{fmtDayCount(config.autoHalfDayCutoverDate ? model.lopDays : model.summary.absent)}</strong>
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
    </div>
  );
}
