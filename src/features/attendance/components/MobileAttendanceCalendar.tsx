import { useMemo, useState, type FormEvent } from 'react';
import { CalendarHeart, ChevronLeft, ChevronRight, ClipboardCheck } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { EmptyState } from '@/components/feedback/EmptyState';
import { InlineError } from '@/components/feedback/InlineError';
import { SkeletonRows } from '@/components/feedback/Skeleton';
import { BottomSheet, PageHeader, StatTile, StatusChip } from '@/components/mobile';
import { useToast } from '@/contexts/toastContext';
import { type HolidayMap } from '@/lib/attendanceRules';
import type { OfficeConfig } from '@/lib/officeSettings';
import { formatHHmm, istMinutesOfDay } from '@/lib/time';
import type { WithId } from '@/services/supabase/realtime';
import type { Attendance, Holiday, LeaveRecord, UserProfile } from '@/types';
import { formatDate, formatDuration, formatTime, toJsDate, type Dayjs } from '@/utils/date';
import {
  buildMobileAttendanceMonthMap,
  normalizeHolidayType,
  type MobileCalendarDayEntry,
} from '../utils/mobileCalendarMap';

const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const fmtDays = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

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
  const { notify } = useToast();
  const [selectedDate, setSelectedDate] = useState<string>(today);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [correctionMode, setCorrectionMode] = useState(false);
  const [reqClockIn, setReqClockIn] = useState('10:00');
  const [reqClockOut, setReqClockOut] = useState('19:00');
  const [reqReason, setReqReason] = useState('');
  const [reqFeedback, setReqFeedback] = useState<string | null>(null);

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
    setCorrectionMode(false);
    setReqFeedback(null);
    setReqReason('');
    const clockInDate = toJsDate(entry.attendance?.clockInAt);
    const clockOutDate = toJsDate(entry.attendance?.clockOutAt);
    setReqClockIn(clockInDate ? formatHHmm(istMinutesOfDay(clockInDate)) : '10:00');
    setReqClockOut(clockOutDate ? formatHHmm(istMinutesOfDay(clockOutDate)) : '19:00');
    setSheetOpen(true);
  };

  const submitCorrectionRequest = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedEntry) return;
    const summaryText = `Correction request (${selectedEntry.dateKey} IST): Check-in ${reqClockIn}${
      reqClockOut ? `, Check-out ${reqClockOut}` : ''
    } — Reason: ${reqReason.trim()}`;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(summaryText);
        notify('Correction request copied — share with your administrator.');
      } else {
        notify('Correction request prepared for your administrator.');
      }
    } catch {
      notify('Correction request prepared for your administrator.');
    }
    setReqFeedback(summaryText);
    setCorrectionMode(false);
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

      <BottomSheet
        open={sheetOpen && selectedEntry !== null}
        title={selectedEntry ? formatDate(selectedEntry.dateKey, 'dddd, D MMMM YYYY') : 'Day details'}
        subtitle="IST office calendar"
        onClose={() => setSheetOpen(false)}
      >
        {selectedEntry && (
          <div className="m-stack">
            {selectedEntry.kind === 'holiday' && selectedEntry.holiday && (
              <>
                <div className="m-row-between">
                  <strong style={{ fontSize: 16 }}>{selectedEntry.holiday.name}</strong>
                  <span
                    className={`m-chip ${
                      selectedEntry.holiday.holidayType === 'company' ? 'tone-teal' : 'tone-pink'
                    }`}
                  >
                    {selectedEntry.holiday.holidayType === 'company' ? 'Company holiday' : 'Government holiday'}
                  </span>
                </div>
                <div className="m-list-card">
                  <div className="m-list-row">
                    <div className="m-list-row-body">
                      <div className="m-list-row-title">Office closed</div>
                      <div className="m-list-row-sub">Paid, no leave deducted</div>
                    </div>
                  </div>
                </div>
              </>
            )}

            {selectedEntry.kind === 'leave' && selectedEntry.leave && (
              <>
                <div className="m-row-between">
                  <strong style={{ fontSize: 16 }}>
                    {selectedEntry.leave.leaveTypeName || selectedEntry.leave.leaveType}
                  </strong>
                  <StatusChip label={selectedEntry.leave.status === 'pending' ? 'Pending' : 'Approved'} />
                </div>
                <div className="m-list-card">
                  <div className="m-list-row">
                    <div className="m-list-row-body">
                      <div className="m-list-row-title">Duration</div>
                      <div className="m-list-row-sub">
                        {fmtDays(selectedEntry.leave.duration)} day{selectedEntry.leave.duration === 1 ? '' : 's'}
                      </div>
                    </div>
                  </div>
                  <div className="m-list-row">
                    <div className="m-list-row-body">
                      <div className="m-list-row-title">Approver</div>
                      <div className="m-list-row-sub">
                        {selectedEntry.leave.status === 'pending'
                          ? 'Pending review'
                          : selectedEntry.leave.reviewedBy
                            ? 'Administrator'
                            : 'Workspace admin'}
                      </div>
                    </div>
                  </div>
                  <div className="m-list-row">
                    <div className="m-list-row-body">
                      <div className="m-list-row-title">Reason</div>
                      <div className="m-list-row-sub">{selectedEntry.leave.reason || '—'}</div>
                    </div>
                  </div>
                  <div className="m-list-row">
                    <div className="m-list-row-body">
                      <div className="m-list-row-title">Balance after</div>
                      <div className="m-list-row-sub">
                        {balanceAvailable !== null ? `${fmtDays(balanceAvailable)} days available` : '—'}
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}

            {selectedEntry.kind === 'worked' && selectedEntry.attendance && (
              <>
                <div className="m-row-between">
                  <StatusChip
                    label={selectedEntry.isLate ? `Late (+${selectedEntry.lateMinutes}m)` : selectedEntry.summaryLabel}
                    tone={selectedEntry.isLate ? 'amber' : 'green'}
                  />
                  <span style={{ fontSize: 12, color: 'var(--ta-m-muted)' }}>{selectedEntry.shiftLabel}</span>
                </div>
                <div className="m-grid-3">
                  <StatTile label="Check-in" value={formatTime(selectedEntry.attendance.clockInAt)} tone="green" />
                  <StatTile
                    label="Check-out"
                    value={selectedEntry.attendance.clockOutAt ? formatTime(selectedEntry.attendance.clockOutAt) : '—:—'}
                    tone="indigo"
                  />
                  <StatTile
                    label="Total hours"
                    value={selectedEntry.workingMinutes ? formatDuration(selectedEntry.workingMinutes) : '—:—'}
                    tone="blue"
                  />
                </div>
                {!correctionMode && (
                  <button type="button" className="m-pill-btn" onClick={() => setCorrectionMode(true)}>
                    Request correction
                  </button>
                )}
              </>
            )}

            {(selectedEntry.kind === 'absent' ||
              selectedEntry.kind === 'weekly_off' ||
              selectedEntry.kind === 'future') && (
              <>
                <div className="m-row-between">
                  <StatusChip
                    label={
                      selectedEntry.kind === 'absent'
                        ? 'Absent'
                        : selectedEntry.kind === 'weekly_off'
                          ? 'Weekly off'
                          : 'Scheduled'
                    }
                    tone={selectedEntry.kind === 'absent' ? 'red' : 'grey'}
                  />
                  <span style={{ fontSize: 12, color: 'var(--ta-m-muted)' }}>{selectedEntry.shiftLabel}</span>
                </div>
                <div className="m-card" style={{ padding: 12 }}>
                  <p style={{ margin: 0, fontSize: 13, color: 'var(--ta-m-muted)' }}>No clock-in recorded</p>
                </div>
                {selectedEntry.kind === 'absent' && !correctionMode && (
                  <button type="button" className="m-pill-btn" onClick={() => setCorrectionMode(true)}>
                    Request correction
                  </button>
                )}
              </>
            )}

            {correctionMode && (
              <form className="m-stack" onSubmit={(e) => void submitCorrectionRequest(e)}>
                <div className="m-grid-2">
                  <label className="m-field">
                    Desired check-in
                    <input type="time" value={reqClockIn} onChange={(e) => setReqClockIn(e.target.value)} required />
                  </label>
                  <label className="m-field">
                    Desired check-out
                    <input type="time" value={reqClockOut} onChange={(e) => setReqClockOut(e.target.value)} />
                  </label>
                </div>
                <label className="m-field">
                  Reason
                  <textarea
                    value={reqReason}
                    onChange={(e) => setReqReason(e.target.value)}
                    minLength={5}
                    placeholder="Explain what needs to be corrected"
                    required
                  />
                </label>
                <div className="m-grid-2">
                  <button type="button" className="m-pill-btn" onClick={() => setCorrectionMode(false)}>
                    Cancel
                  </button>
                  <button type="submit" className="m-pill-btn primary">
                    Prepare request
                  </button>
                </div>
              </form>
            )}

            {reqFeedback && (
              <Alert tone="success">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <ClipboardCheck size={14} aria-hidden="true" />
                  <span>{reqFeedback}</span>
                </span>
              </Alert>
            )}
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
