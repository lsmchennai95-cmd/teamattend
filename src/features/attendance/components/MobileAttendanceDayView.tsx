import { CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, Clock3, Edit3, Eye, Leaf } from 'lucide-react';
import { EmptyState } from '@/components/feedback/EmptyState';
import { StatusChip } from '@/components/mobile';
import type { OfficeConfig } from '@/lib/officeSettings';
import { weekdayOfKey } from '@/lib/time';
import type { TamilCalendarDay } from '@/types';
import { formatDate, formatDuration, formatTime } from '@/utils/date';
import type { MobileCalendarDayEntry } from '../utils/mobileCalendarMap';
import { HolidayCategoryIcon } from './HolidayIcons';

function isoWeekNumber(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  return Math.ceil(((dt.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
}

function format12HourHHmm(hhmm: string): string {
  const [hRaw, mRaw] = hhmm.split(':').map(Number);
  const period = hRaw >= 12 ? 'PM' : 'AM';
  const h12 = hRaw % 12 === 0 ? 12 : hRaw % 12;
  return `${String(h12).padStart(2, '0')}:${String(mRaw).padStart(2, '0')} ${period}`;
}

export function MobileAttendanceDayView({
  entry,
  employeeName,
  today,
  config,
  policySummary,
  tamilDay = null,
  showTamilCalendar = true,
  onShiftDay,
  onJumpToday,
  onViewDetails,
  onRequestCorrection,
  onViewHolidayInfo,
}: {
  entry: MobileCalendarDayEntry;
  employeeName: string;
  today: string;
  config: OfficeConfig;
  policySummary?: { name: string; monthlyCredit: number; carryForwardEnabled: boolean } | null;
  tamilDay?: TamilCalendarDay | null;
  showTamilCalendar?: boolean;
  onShiftDay: (deltaDays: number) => void;
  onJumpToday: () => void;
  onViewDetails: (entry: MobileCalendarDayEntry) => void;
  onRequestCorrection: (entry: MobileCalendarDayEntry) => void;
  onViewHolidayInfo: () => void;
}) {
  const weekNo = isoWeekNumber(entry.dateKey);
  const sched = config.schedule[weekdayOfKey(entry.dateKey)];
  const shiftStartLabel = sched?.working ? format12HourHHmm(sched.start) : 'Off';
  const isPastWorkingDay = !entry.isFuture && !entry.isToday && !entry.isSunday && entry.kind !== 'holiday';

  const isAutoCheckout = Boolean(entry.attendance?.autoCheckedOut || entry.attendance?.checkOutSource === 'auto');

  return (
    <div className="m-att-day-stack">
      <div className="m-att-day-nav">
        <button
          type="button"
          className="m-att-month-nav"
          aria-label="Previous day"
          onClick={() => onShiftDay(-1)}
        >
          <ChevronLeft size={18} aria-hidden="true" />
        </button>

        <div className="m-att-day-nav-center">
          <strong>{formatDate(entry.dateKey, 'ddd, D MMM YYYY')}</strong>
          <span>Week {weekNo}</span>
        </div>

        <div className="m-att-day-nav-right">
          {entry.dateKey !== today && (
            <button type="button" className="m-att-today-jump" onClick={onJumpToday}>
              Today
            </button>
          )}
          <button
            type="button"
            className="m-att-month-nav"
            aria-label="Next day"
            onClick={() => onShiftDay(1)}
          >
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        </div>
      </div>

      {showTamilCalendar && tamilDay && (
        <div className="m-att-tamil-row">
          <span>Tamil date</span>
          <strong className="ta-tamil-text">
            {tamilDay.tamilMonth} {tamilDay.tamilDay} · {tamilDay.tamilMonthTa} {tamilDay.tamilDay}
          </strong>
        </div>
      )}

      {entry.kind === 'holiday' && entry.holiday ? (
        <>
          <section
            className={`m-att-holiday-day-card tone-${entry.holiday.holidayType}`}
            aria-label="Holiday summary"
          >
            <div className="m-row-between">
              <span className={`m-att-hol-badge tone-${entry.holiday.holidayType}`}>
                <HolidayCategoryIcon kind={entry.holiday.holidayType} size={13} />
                <span>
                  {entry.holiday.holidayType === 'company'
                    ? 'Company Holiday'
                    : entry.holiday.holidayType === 'optional'
                      ? 'Optional Holiday'
                      : 'Government Holiday'}
                </span>
              </span>
              <span className="m-att-hol-state-chip">{entry.holiday.state || 'Tamil Nadu'}</span>
            </div>

            <h2 className="m-att-hol-day-title">{entry.holiday.name}</h2>
            {entry.holiday.nameTa && (
              <p className="m-att-hol-day-ta ta-tamil-text">{entry.holiday.nameTa}</p>
            )}
            <p className="m-att-hol-day-date">{formatDate(entry.dateKey, 'dddd, D MMMM YYYY')}</p>

            {entry.holiday.isOptional ? (
              <div className="m-att-hol-policy-box">
                <strong>Applicable Leave Policy</strong>
                <p>
                  {policySummary
                    ? `${policySummary.name} · ${policySummary.monthlyCredit} leave/month${
                        policySummary.carryForwardEnabled ? ' · Carry-forward enabled' : ''
                      }. Optional holidays follow employee eligibility & leave approval.`
                    : 'Optional holiday follows your assigned leave policy and approval workflow.'}
                </p>
              </div>
            ) : (
              <div className="m-att-hol-assurances">
                <div className="m-att-hol-assurance-item">
                  <CheckCircle2 size={15} aria-hidden="true" />
                  <span>Office Closed</span>
                </div>
                <div className="m-att-hol-assurance-item">
                  <CheckCircle2 size={15} aria-hidden="true" />
                  <span>No attendance required</span>
                </div>
                <div className="m-att-hol-assurance-item">
                  <CheckCircle2 size={15} aria-hidden="true" />
                  <span>No leave deduction</span>
                </div>
              </div>
            )}

            <button type="button" className="m-pill-btn" onClick={onViewHolidayInfo}>
              <CalendarDays size={16} aria-hidden="true" />
              <span>View holiday information</span>
            </button>
          </section>

          {entry.attendance && (
            <section className="m-att-cal-card m-stack" aria-label="Recorded attendance on holiday">
              <div className="m-row-between">
                <h2 className="m-att-card-heading">Recorded Attendance</h2>
                <StatusChip label={entry.attendance.status} tone="green" />
              </div>
              <div className="m-att-week-times">
                <div>
                  <span>Check-in</span>
                  <strong>{formatTime(entry.attendance.clockInAt)}</strong>
                </div>
                <div>
                  <span>Check-out</span>
                  <strong>{entry.attendance.clockOutAt ? formatTime(entry.attendance.clockOutAt) : '—:—'}</strong>
                </div>
                <div>
                  <span>Total</span>
                  <strong>{entry.workingMinutes ? formatDuration(entry.workingMinutes) : '—:—'}</strong>
                </div>
              </div>
              <button type="button" className="m-pill-btn" onClick={() => onViewDetails(entry)}>
                <Eye size={16} aria-hidden="true" />
                <span>View details</span>
              </button>
            </section>
          )}
        </>
      ) : entry.kind === 'worked' && entry.attendance ? (
        <>
          <section className="m-att-day-hero-card" aria-label="Daily attendance summary">
            <div className="m-att-day-hero-top">
              <div>
                <span className="m-att-day-hero-emp">{employeeName}</span>
                <h2>{formatDate(entry.dateKey, 'dddd, D MMMM')}</h2>
              </div>
              <span className={`m-att-day-hero-status ${entry.isLate ? 'is-late' : 'is-present'}`}>
                {entry.isLate ? `Late (+${entry.lateMinutes}m)` : entry.summaryLabel}
              </span>
            </div>

            <div className="m-att-day-hero-metrics">
              <div>
                <span>Check-in</span>
                <strong>{formatTime(entry.attendance.clockInAt)}</strong>
              </div>
              <div>
                <span>Check-out</span>
                <strong>{entry.attendance.clockOutAt ? formatTime(entry.attendance.clockOutAt) : '—:—'}</strong>
              </div>
              <div>
                <span>Total hours</span>
                <strong>{entry.workingMinutes ? formatDuration(entry.workingMinutes) : '—:—'}</strong>
              </div>
            </div>

            <div className="m-att-day-hero-shift">{entry.shiftLabel}</div>
          </section>

          <section className="m-att-cal-card" aria-label="Daily timeline">
            <h2 className="m-att-card-heading" style={{ marginBottom: 12 }}>
              Daily timeline
            </h2>
            <ol className="m-att-timeline">
              <li className="m-att-timeline-item">
                <span className="m-att-tl-marker is-shift" aria-hidden="true" />
                <div className="m-att-tl-body">
                  <strong>Shift start</strong>
                  <span>{shiftStartLabel} IST</span>
                </div>
              </li>

              <li className="m-att-timeline-item">
                <span className={`m-att-tl-marker ${entry.isLate ? 'is-late' : 'is-done'}`} aria-hidden="true" />
                <div className="m-att-tl-body">
                  <strong>Checked in</strong>
                  <span>
                    {formatTime(entry.attendance.clockInAt)} ·{' '}
                    {entry.isLate ? `Late by ${entry.lateMinutes}m` : 'On time'}
                  </span>
                </div>
              </li>

              <li className="m-att-timeline-item">
                <span
                  className={`m-att-tl-marker ${entry.attendance.clockOutAt ? 'is-done' : 'is-pending'}`}
                  aria-hidden="true"
                />
                <div className="m-att-tl-body">
                  <strong>Checked out</strong>
                  <span>
                    {entry.attendance.clockOutAt
                      ? `${formatTime(entry.attendance.clockOutAt)}${isAutoCheckout ? ' · Auto check-out' : ''}`
                      : 'Not checked out yet'}
                  </span>
                </div>
              </li>

              <li className="m-att-timeline-item">
                <span className="m-att-tl-marker is-total" aria-hidden="true" />
                <div className="m-att-tl-body">
                  <strong>Total working hours</strong>
                  <span>{entry.workingMinutes ? formatDuration(entry.workingMinutes) : '—'}</span>
                </div>
              </li>
            </ol>

            <div className="m-att-day-actions">
              <button type="button" className="m-pill-btn" onClick={() => onViewDetails(entry)}>
                <Eye size={16} aria-hidden="true" />
                <span>View details</span>
              </button>
              {isPastWorkingDay && (
                <button type="button" className="m-pill-btn primary" onClick={() => onRequestCorrection(entry)}>
                  <Edit3 size={16} aria-hidden="true" />
                  <span>Request correction</span>
                </button>
              )}
            </div>
          </section>
        </>
      ) : entry.derivedCharge ? (() => {
        const dc = entry.derivedCharge;
        const isHoliday = dc.chargeKind === 'holiday_sandwich';
        const isLatePen = dc.chargeKind === 'late_penalty';
        const isLop = dc.lopPortion > 0;
        const cardTitle = isHoliday
          ? isLop ? 'Holiday sandwich (LOP)' : 'Holiday sandwich (leave)'
          : isLatePen
            ? isLop ? 'Late penalty (LOP)' : 'Late penalty (leave)'
            : isLop ? 'Sandwich Sunday (LOP)' : 'Sandwich Sunday (leave)';
        const iconColor = isLop ? '#b91c1c' : isHoliday ? '#db2777' : isLatePen ? '#854d0e' : '#f97316';
        const chipTone = isLop ? 'red' : isHoliday ? 'pink' : isLatePen ? 'late' : 'orange';
        return (
        <section className="m-att-cal-card m-stack" aria-label={cardTitle}>
          <div className="m-row-between">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Leaf
                size={18}
                style={{ color: iconColor }}
                aria-hidden="true"
              />
              <h2 className="m-att-card-heading">
                {cardTitle}
              </h2>
            </div>
            <StatusChip
              label={isLop ? 'LOP' : 'Leave'}
              tone={chipTone}
            />
          </div>
          <p className="m-att-card-sub">{dc.reasonText}</p>
          <button type="button" className="m-pill-btn primary" onClick={() => onViewDetails(entry)}>
            <Eye size={16} aria-hidden="true" />
            <span>View details</span>
          </button>
        </section>
        );
      })() : entry.kind === 'leave' && entry.leave ? (
        <section className="m-att-cal-card m-stack" aria-label="Leave summary">
          <div className="m-row-between">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Leaf size={18} style={{ color: '#5b3fd6' }} aria-hidden="true" />
              <h2 className="m-att-card-heading">{entry.leave.leaveTypeName || entry.leave.leaveType}</h2>
            </div>
            <StatusChip
              label={entry.leave.status === 'pending' ? 'Pending' : 'Approved'}
              tone={entry.leave.status === 'pending' ? 'amber' : 'indigo'}
            />
          </div>
          <p className="m-att-card-sub">{entry.leave.reason || 'No reason provided.'}</p>
          <button type="button" className="m-pill-btn primary" onClick={() => onViewDetails(entry)}>
            <Eye size={16} aria-hidden="true" />
            <span>View leave details</span>
          </button>
        </section>
      ) : entry.isSunday || entry.kind === 'weekly_off' ? (
        <section className="m-att-cal-card" aria-label="Weekly off">
          <EmptyState
            title="Weekly Off · Sunday"
            text="Sunday is the configured weekly holiday. No attendance is required."
          />
        </section>
      ) : entry.isFuture ? (
        <section className="m-att-cal-card" aria-label="Upcoming workday">
          <EmptyState
            title="Scheduled working day"
            text={`${formatDate(entry.dateKey, 'dddd, D MMMM YYYY')} (${entry.shiftLabel}). No attendance recorded yet.`}
          />
        </section>
      ) : (
        <section className="m-att-cal-card m-stack" aria-label="No attendance record">
          <div className="m-row-between">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Clock3 size={18} style={{ color: '#e5484d' }} aria-hidden="true" />
              <h2 className="m-att-card-heading">No attendance record</h2>
            </div>
            <StatusChip label={entry.summaryLabel} tone="red" />
          </div>
          <EmptyState text="No clock-in or approved leave was recorded for this working day." />
          {isPastWorkingDay && (
            <button type="button" className="m-pill-btn primary" onClick={() => onRequestCorrection(entry)}>
              <Edit3 size={16} aria-hidden="true" />
              <span>Request correction</span>
            </button>
          )}
        </section>
      )}
    </div>
  );
}
