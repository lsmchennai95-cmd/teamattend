import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ClipboardCheck } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { BottomSheet, StatTile, StatusChip } from '@/components/mobile';
import { useToast } from '@/contexts/toastContext';
import { useSession } from '@/features/auth/hooks/useSession';
import { CancelLeaveSheet } from '@/features/leave/components/CancelLeaveSheet';
import { PastLeaveCancelNotice } from '@/features/leave/components/PastLeaveCancelNotice';
import { isShiftRuleActive } from '@/lib/attendanceRules';
import { canCancelLeaveOnDate, isPastLeaveCancelLocked } from '@/lib/leaveRules';
import { formatInr } from '@/lib/salary';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { formatHHmm, istMinutesOfDay, parseHHmm, weekdayOfKey } from '@/lib/time';
import type { WithId } from '@/services/supabase/realtime';
import type { LeaveRecord, TamilCalendarDay } from '@/types';
import { formatDate, formatDateTime, formatDuration, formatTime, toJsDate } from '@/utils/date';
import { formatDerivedChargeSummaryLine } from '@/lib/traineeLeave';
import type { MobileCalendarDayEntry } from '../utils/mobileCalendarMap';

const fmtDays = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

function fmtShortHour(totalMin: number): string {
  const h24 = Math.floor(totalMin / 60) % 24;
  const m = totalMin % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  return m === 0 ? `${h12} ${suffix}` : `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

export function DayDetailSheet({
  entry,
  open,
  onClose,
  balanceAvailable,
  policySummary,
  openInCorrectionMode = false,
  tamilDay = null,
  showTamilCalendar = true,
  dayRate = null,
}: {
  entry: MobileCalendarDayEntry | null;
  open: boolean;
  onClose: () => void;
  balanceAvailable: number | null;
  policySummary?: { name: string; monthlyCredit: number; carryForwardEnabled: boolean } | null;
  openInCorrectionMode?: boolean;
  tamilDay?: TamilCalendarDay | null;
  showTamilCalendar?: boolean;
  /** Optional salary day rate from an already-loaded report (never fetched/logged here). */
  dayRate?: number | null;
}) {
  const { notify } = useToast();
  const { profile } = useSession();
  const { config } = useOfficeConfig();
  const today = useOfficeToday();
  const [correctionForKey, setCorrectionForKey] = useState<string | null>(null);
  const [reqClockIn, setReqClockIn] = useState('10:00');
  const [reqClockOut, setReqClockOut] = useState('19:00');
  const [reqReason, setReqReason] = useState('');
  const [feedbackText, setFeedbackText] = useState<{ dateKey: string; text: string } | null>(null);
  const [cancellingLeave, setCancellingLeave] = useState<WithId<LeaveRecord> | null>(null);

  const correctionMode = Boolean(
    entry && (correctionForKey === entry.dateKey || (openInCorrectionMode && correctionForKey !== '__cancelled__')),
  );
  const reqFeedback = entry && feedbackText?.dateKey === entry.dateKey ? feedbackText.text : null;

  const startCorrection = () => {
    if (!entry) return;
    const clockInDate = toJsDate(entry.attendance?.clockInAt);
    const clockOutDate = toJsDate(entry.attendance?.clockOutAt);
    setReqClockIn(clockInDate ? formatHHmm(istMinutesOfDay(clockInDate)) : '10:00');
    setReqClockOut(clockOutDate ? formatHHmm(istMinutesOfDay(clockOutDate)) : '19:00');
    setReqReason('');
    setFeedbackText(null);
    setCorrectionForKey(entry.dateKey);
  };

  const handleClose = () => {
    setCorrectionForKey(null);
    setFeedbackText(null);
    onClose();
  };

  const submitCorrectionRequest = async (event: FormEvent) => {
    event.preventDefault();
    if (!entry) return;
    const summaryText = `Correction request (${entry.dateKey} IST): Check-in ${reqClockIn}${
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
    setCorrectionForKey(null);
    setFeedbackText({ dateKey: entry.dateKey, text: summaryText });
  };

  return (
    <BottomSheet
      open={open && entry !== null}
      title={entry ? formatDate(entry.dateKey, 'ddd, D MMMM') : 'Day details'}
      subtitle={entry ? entry.shiftLabel : 'IST office calendar'}
      onClose={handleClose}
    >
      {entry && (
        <div className="m-stack">
          {showTamilCalendar && tamilDay && (
            <div className="m-att-tamil-row">
              <span>Tamil date</span>
              <strong className="ta-tamil-text">
                {tamilDay.tamilMonth} {tamilDay.tamilDay} · {tamilDay.tamilMonthTa} {tamilDay.tamilDay}
              </strong>
            </div>
          )}

          {entry.kind === 'holiday' && entry.holiday && (
            <>
              <div className="m-row-between">
                <div>
                  <strong style={{ fontSize: 16 }}>{entry.holiday.name}</strong>
                  {entry.holiday.nameTa && (
                    <div className="ta-tamil-text" style={{ fontSize: 13, color: '#4b4a7a', marginTop: 2 }}>
                      {entry.holiday.nameTa}
                    </div>
                  )}
                </div>
                <span
                  className={`m-chip ${
                    entry.holiday.holidayType === 'company'
                      ? 'tone-green'
                      : entry.holiday.holidayType === 'optional'
                        ? 'tone-amber'
                        : 'tone-pink'
                  }`}
                >
                  {entry.holiday.holidayType === 'company'
                    ? 'Company holiday'
                    : entry.holiday.holidayType === 'optional'
                      ? 'Optional / Festival holiday'
                      : 'Government holiday'}
                </span>
              </div>
              <div className="m-list-card">
                {entry.holiday.isOptional ? (
                  <>
                    <div className="m-list-row">
                      <div className="m-list-row-body">
                        <div className="m-list-row-title">Optional holiday policy</div>
                        <div className="m-list-row-sub">
                          {policySummary
                            ? `${policySummary.name} · ${policySummary.monthlyCredit} day(s)/month${
                                policySummary.carryForwardEnabled ? ', carry-forward enabled' : ''
                              }`
                            : 'Office remains open; apply via Leave if observing this optional holiday.'}
                        </div>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="m-list-row">
                    <div className="m-list-row-body">
                      <div className="m-list-row-title">Office closed</div>
                      <div className="m-list-row-sub">No attendance required · Paid, no leave deducted</div>
                    </div>
                  </div>
                )}
                {entry.holiday.description && (
                  <div className="m-list-row">
                    <div className="m-list-row-body">
                      <div className="m-list-row-title">Notes</div>
                      <div className="m-list-row-sub">{entry.holiday.description}</div>
                    </div>
                  </div>
                )}
              </div>
              {entry.attendance && (
                <div className="m-grid-3">
                  <StatTile label="Check-in" value={formatTime(entry.attendance.clockInAt)} tone="green" />
                  <StatTile
                    label="Check-out"
                    value={entry.attendance.clockOutAt ? formatTime(entry.attendance.clockOutAt) : '—:—'}
                    tone="indigo"
                  />
                  <StatTile
                    label="Total"
                    value={entry.workingMinutes ? formatDuration(entry.workingMinutes) : '—:—'}
                    tone="blue"
                  />
                </div>
              )}
            </>
          )}

          {entry.derivedCharge && entry.derivedCharge.chargeKind !== 'auto_half_day' && entry.derivedCharge.chargeKind !== 'absent_leave' && (() => {
            const dc = entry.derivedCharge;
            const related = entry.relatedLeaves ?? [];
            const titleLabel =
              dc.chargeKind === 'holiday_sandwich'
                ? 'Holiday sandwich'
                : dc.chargeKind === 'late_penalty'
                  ? 'Late penalty deduction'
                  : 'Sunday sandwich';
            return (
              <div className="m-stack" data-testid="day-detail-sunday-sandwich">
                <div className="m-row-between">
                  <strong style={{ fontSize: 16 }}>{titleLabel}</strong>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {dc.paidPortion > 0 && (
                      <StatusChip
                        label={`${fmtDays(dc.paidPortion)}d leave`}
                        tone={dc.chargeKind === 'holiday_sandwich' ? 'pink' : dc.chargeKind === 'late_penalty' ? 'late' : 'orange'}
                      />
                    )}
                    {dc.lopPortion > 0 && (
                      <StatusChip label={`${fmtDays(dc.lopPortion)}d LOP`} tone="red" />
                    )}
                  </div>
                </div>
                {dc.lopPortion > 0 ? (
                  <Alert tone="error">{dc.reasonText}</Alert>
                ) : (
                  <div className="m-info-banner">{dc.reasonText}</div>
                )}
                <div className="m-list-card">
                  <div className="m-list-row">
                    <div className="m-list-row-body">
                      <div className="m-list-row-title">{formatDerivedChargeSummaryLine(dc)}</div>
                      <div className="m-list-row-sub">
                        {fmtDays(dc.portion)} day ({dc.paidPortion > 0 ? `${fmtDays(dc.paidPortion)}d paid` : '0d paid'}
                        {dc.lopPortion > 0 ? ` · ${fmtDays(dc.lopPortion)}d LOP` : ''})
                      </div>
                    </div>
                  </div>
                  <div className="m-list-row">
                    <div className="m-list-row-body">
                      <div className="m-list-row-title">
                        {dc.chargeKind === 'late_penalty' ? 'Source records' : 'Related leave request(s)'}
                      </div>
                      <div className="m-list-row-sub">
                        {related.length > 0
                          ? related
                              .map((r) =>
                                r.endDate !== r.startDate
                                  ? `${r.leaveTypeName || r.leaveType} (${formatDate(r.startDate, 'D MMM')} – ${formatDate(r.endDate, 'D MMM')})`
                                  : `${r.leaveTypeName || r.leaveType} (${formatDate(r.startDate, 'D MMM YYYY')})`,
                              )
                              .join(', ')
                          : dc.sourceAttendanceIds.length > 0
                            ? `${dc.sourceAttendanceIds.length} attendance record(s)`
                            : dc.sourceRequestIds.length > 0
                              ? `${dc.sourceRequestIds.length} linked leave request(s)`
                              : 'Active company leave policy'}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}

          {entry.kind === 'leave' && entry.leave && !entry.derivedCharge && (() => {
            const leaveRecord = entry.leave;
            const canCancel = canCancelLeaveOnDate(leaveRecord, today) && Boolean(profile);
            const pastCancelLocked = isPastLeaveCancelLocked(leaveRecord, today);
            const isApplied = leaveRecord.status === 'approved' || leaveRecord.status === 'recorded';
            const chipLabel = entry.halfDayVisual
              ? `Half day · ${isApplied ? 'Applied' : 'Cancelled'}`
              : isApplied
                ? 'Applied'
                : leaveRecord.status === 'pending'
                  ? 'Pending'
                  : 'Cancelled';
            return (
              <>
                <div className="m-row-between">
                  <strong style={{ fontSize: 16 }}>
                    {leaveRecord.leaveTypeName || leaveRecord.leaveType}
                  </strong>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    {entry.isLopDay && <StatusChip label="LOP" tone="red" />}
                    <StatusChip label={chipLabel} tone={isApplied ? 'green' : 'grey'} />
                  </div>
                </div>
                {entry.isLopDay && (
                  <Alert tone="error">
                    Leave balance was finished, so this day is Loss of Pay.
                  </Alert>
                )}
                {entry.halfDayVisual && (
                  <div className="m-list-card">
                    <div className="m-list-row">
                      <div className="m-list-row-body">
                        <div className="m-list-row-title">Half-day schedule</div>
                        <div className="m-list-row-sub">
                          Half day leave, {entry.leaveSessionLabel || 'morning or afternoon'},{' '}
                          {isApplied ? 'Applied' : 'Cancelled'}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
                <div className="m-list-card">
                  <div className="m-list-row">
                    <div className="m-list-row-body">
                      <div className="m-list-row-title">Duration</div>
                      <div className="m-list-row-sub">
                        {fmtDays(leaveRecord.duration)} day{leaveRecord.duration === 1 ? '' : 's'}
                      </div>
                    </div>
                  </div>
                  <div className="m-list-row">
                    <div className="m-list-row-body">
                      <div className="m-list-row-title">Applied on</div>
                      <div className="m-list-row-sub">
                        {leaveRecord.createdAt ? formatDateTime(leaveRecord.createdAt) : '—'}
                      </div>
                    </div>
                  </div>
                  <div className="m-list-row">
                    <div className="m-list-row-body">
                      <div className="m-list-row-title">Reason</div>
                      <div className="m-list-row-sub">{leaveRecord.reason || '—'}</div>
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
                {entry.linkedDerivedCharges && entry.linkedDerivedCharges.length > 0 && (
                  <div className="m-list-card" data-testid="day-detail-linked-sandwich">
                    {entry.linkedDerivedCharges.map((dc) => (
                      <div key={dc.id} className="m-list-row">
                        <div className="m-list-row-body">
                          <div className="m-list-row-title">{formatDerivedChargeSummaryLine(dc)}</div>
                          <div className="m-list-row-sub">{dc.reasonText}</div>
                        </div>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                          {dc.paidPortion > 0 && (
                            <StatusChip
                              label={`${fmtDays(dc.paidPortion)}d leave`}
                              tone={dc.chargeKind === 'holiday_sandwich' ? 'pink' : dc.chargeKind === 'late_penalty' ? 'late' : 'orange'}
                            />
                          )}
                          {dc.lopPortion > 0 && (
                            <StatusChip label={`${fmtDays(dc.lopPortion)}d LOP`} tone="red" />
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {canCancel && (
                  <button
                    type="button"
                    className="m-leave-item-cancel-btn"
                    onClick={() => setCancellingLeave(leaveRecord)}
                    data-testid="day-detail-cancel-leave-btn"
                  >
                    Cancel this leave
                  </button>
                )}
                {pastCancelLocked && <PastLeaveCancelNotice />}
              </>
            );
          })()}

          {entry.kind === 'worked' && entry.attendance && (() => {
            const isAuto = Boolean(entry.attendance.autoCheckedOut || entry.attendance.checkOutSource === 'auto');
            const isEdited = Boolean(entry.attendance.checkInEdited || entry.attendance.checkOutEdited);
            const isFlaggedOpen = !entry.attendance.clockOutAt && entry.attendance.status === 'Incomplete';
            const isNeedsReview = Boolean(entry.needsReview || entry.attendance.status === 'Needs review');
            const shiftActive = isShiftRuleActive(entry.dateKey, config);
            const isAutoHalf = Boolean(
              shiftActive &&
                entry.derivedCharge &&
                entry.derivedCharge.status === 'active' &&
                entry.derivedCharge.chargeKind === 'auto_half_day',
            );
            const isHalfLop = Boolean(entry.isLopDay || (isAutoHalf && (entry.derivedCharge?.lopPortion ?? 0) > 0));
            const isLateHalfDay = entry.halfDayVisual === 'late_and_half';
            const isPresentHalfLeave = entry.halfDayVisual === 'approved_half';
            const isHalfDayPresentOnly = entry.halfDayVisual === 'half_day_present';
            const isHalfLeave = isLateHalfDay || isPresentHalfLeave;
            const isAnyHalf = isHalfLeave || isHalfDayPresentOnly || isAutoHalf;
            const sched = config.schedule[weekdayOfKey(entry.dateKey)];
            const shiftStartMin = sched?.working ? parseHHmm(sched.start) : 600;
            const shiftEndMin = sched?.working ? parseHHmm(sched.end) : 1140;
            const shiftTotalRawMin = Math.max(1, shiftEndMin - shiftStartMin);
            const targetNetMin =
              entry.shiftTargetMinutes ?? Math.max(60, shiftTotalRawMin - (sched?.breakMinutes ?? 0));
            const clockInDate = toJsDate(entry.attendance.clockInAt);
            const rawInLabel = clockInDate ? formatHHmm(istMinutesOfDay(clockInDate)) : '';
            const earlyMin = entry.earlyCheckInMinutes ?? 0;
            const workedRatio = isAnyHalf
              ? Math.max(
                  15,
                  Math.min(
                    85,
                    entry.clampedStartMinute !== undefined && entry.clampedEndMinute !== undefined
                      ? Math.round(((entry.clampedEndMinute - entry.clampedStartMinute) / shiftTotalRawMin) * 100)
                      : 50,
                  ),
                )
              : 100;
            const workedHrsLabel = entry.workingMinutes ? `${(entry.workingMinutes / 60).toFixed(entry.workingMinutes % 60 === 0 ? 0 : 1)}h` : '0h';
            const targetHrsLabel = `${Math.round(targetNetMin / 60)}h`;
            const midTickLabel =
              entry.clampedEndMinute !== undefined && isAnyHalf
                ? fmtShortHour(entry.clampedEndMinute)
                : fmtShortHour(Math.round((shiftStartMin + shiftEndMin) / 2));
            const estimatedLopInr =
              isHalfLop && typeof dayRate === 'number' && dayRate > 0 ? Math.round(dayRate * 0.5) : null;

            return (
              <>
                <div className="m-row-between">
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    {isNeedsReview ? (
                      <StatusChip label="Needs review" tone="amber" />
                    ) : isHalfLeave ? (
                      <>
                        <StatusChip label={isLateHalfDay ? `Late (+${entry.lateMinutes}m)` : 'Present'} tone={isLateHalfDay ? 'late' : 'green'} />
                        <StatusChip
                          label={`Half-day leave · ${entry.leave?.status === 'pending' ? 'Pending' : 'Approved'}`}
                          tone="indigo"
                        />
                      </>
                    ) : isHalfDayPresentOnly || isAutoHalf ? (
                      <>
                        <StatusChip label="Half day" tone="amber" />
                        {isHalfLop ? (
                          <StatusChip label="Half LOP 0.5" tone="red" />
                        ) : (
                          <StatusChip label="Auto leave 0.5" tone="indigo" />
                        )}
                      </>
                    ) : (
                      <StatusChip
                        label={entry.isLate ? `Late (+${entry.lateMinutes}m)` : entry.summaryLabel}
                        tone={entry.isLate ? 'late' : isFlaggedOpen ? 'amber' : 'green'}
                      />
                    )}
                    {isEdited && <StatusChip label="Edited" tone="indigo" />}
                    {isAuto && <StatusChip label="Auto check-out" tone="amber" />}
                  </div>
                </div>

                {shiftActive && entry.attendance.clockOutAt && (
                  <div className="m-counted-bar-card" data-testid="day-detail-counted-bar">
                    <div className="m-counted-bar-head">
                      <span>Counted time</span>
                      <span>
                        {entry.clampedStartMinute !== undefined && entry.clampedEndMinute !== undefined
                          ? `${fmtShortHour(entry.clampedStartMinute)} – ${fmtShortHour(entry.clampedEndMinute)}`
                          : entry.shiftLabel}
                      </span>
                    </div>
                    <div className="m-counted-bar-track" aria-hidden="true">
                      <div
                        className="m-counted-seg-worked"
                        style={{ width: `${isAnyHalf ? workedRatio : Math.min(100, Math.round((entry.workingMinutes / Math.max(1, targetNetMin)) * 100))}%` }}
                      >
                        <span>Worked {workedHrsLabel}</span>
                      </div>
                      {isAnyHalf && (
                        <div
                          className={isHalfLop ? 'm-counted-seg-lop' : 'm-counted-seg-leave'}
                          style={{ width: `${Math.max(15, 100 - workedRatio)}%` }}
                        >
                          <span>{isHalfLop ? 'LOP ½' : 'Leave ½'}</span>
                        </div>
                      )}
                    </div>
                    <div className="m-counted-bar-ticks" aria-hidden="true">
                      <span>{fmtShortHour(shiftStartMin)}</span>
                      {isAnyHalf && <span>{midTickLabel}</span>}
                      <span>{fmtShortHour(shiftEndMin)}</span>
                    </div>
                  </div>
                )}

                {shiftActive && earlyMin > 0 && rawInLabel && (
                  <div className="m-att-early-note" role="note" data-testid="day-detail-early-note">
                    <AlertTriangle size={14} aria-hidden="true" />
                    <span>
                      Early check-in {rawInLabel} is not counted. Counting starts at {sched?.start ?? '10:00'}.
                    </span>
                  </div>
                )}

                <div className="m-grid-3">
                  <StatTile
                    label="Check-in"
                    value={formatTime(entry.attendance.clockInAt)}
                    tone={isLateHalfDay || entry.isLate ? 'late' : 'green'}
                  />
                  <StatTile
                    label="Check-out"
                    value={entry.attendance.clockOutAt ? formatTime(entry.attendance.clockOutAt) : '—:—'}
                    tone={isAuto ? 'amber' : 'indigo'}
                  />
                  <StatTile
                    label={shiftActive ? 'Counted' : 'Total'}
                    value={entry.workingMinutes ? formatDuration(entry.workingMinutes) : '—:—'}
                    tone="blue"
                  />
                </div>

                {isNeedsReview && (
                  <div className="m-att-result-card is-amber" data-testid="day-detail-needs-review-card">
                    <strong>Needs admin review</strong>
                    <p>This day needs admin review. Nothing has been deducted yet.</p>
                  </div>
                )}

                {shiftActive && isHalfLeave && !isNeedsReview && (
                  <div className="m-att-result-card is-green" data-testid="day-detail-approved-half-card">
                    <strong>Day complete, nothing extra deducted.</strong>
                    <p>
                      Worked {workedHrsLabel} with your approved half-day leave ({entry.leaveSessionLabel || 'morning or afternoon'}).
                    </p>
                  </div>
                )}

                {shiftActive && (isAutoHalf || isHalfDayPresentOnly) && !isHalfLeave && !isNeedsReview && (
                  isHalfLop ? (
                    <div className="m-att-result-card is-red" data-testid="day-detail-half-lop-card">
                      <strong>0.5 day LOP</strong>
                      <p>
                        Leave balance is 0, so 0.5 day is LOP.
                        {estimatedLopInr !== null ? (
                          <>
                            {' '}About <strong>{formatInr(estimatedLopInr)}</strong> less pay this month (day rate ÷ 2), before TDS.{' '}
                            <Link to="/employee/salary" className="m-att-result-link">
                              View Salary
                            </Link>
                          </>
                        ) : (
                          <>
                            {' '}
                            <Link to="/employee/salary" className="m-att-result-link">
                              View Salary
                            </Link>
                          </>
                        )}
                      </p>
                    </div>
                  ) : (
                    <div className="m-att-result-card is-purple" data-testid="day-detail-auto-half-card">
                      <strong>Half day leave · 0.5 day</strong>
                      <p>
                        Worked {workedHrsLabel} of {targetHrsLabel}, so it is a half day. 0.5 day is taken from your leave balance.
                        {balanceAvailable !== null ? ` Balance available: ${fmtDays(balanceAvailable)}.` : ''}
                      </p>
                    </div>
                  )
                )}

                {isHalfLeave && entry.leave && canCancelLeaveOnDate(entry.leave, today) && profile && (
                  <button
                    type="button"
                    className="m-leave-item-cancel-btn"
                    onClick={() => setCancellingLeave(entry.leave!)}
                    data-testid="day-detail-cancel-leave-btn"
                  >
                    Cancel this leave
                  </button>
                )}
                {!correctionMode && (
                  <div className="m-grid-2">
                    <button type="button" className="m-pill-btn" onClick={handleClose}>
                      Close
                    </button>
                    <button type="button" className="m-pill-btn primary" onClick={startCorrection}>
                      Request correction
                    </button>
                  </div>
                )}
              </>
            );
          })()}

          {(entry.kind === 'absent' ||
            entry.kind === 'weekly_off' ||
            entry.kind === 'future' ||
            entry.derivedCharge?.chargeKind === 'absent_leave') &&
            (!entry.derivedCharge || entry.derivedCharge.chargeKind === 'absent_leave') && (() => {
              const isAbsentLike =
                entry.kind === 'absent' || entry.derivedCharge?.chargeKind === 'absent_leave';
              const shiftActiveAbsent =
                entry.derivedCharge?.chargeKind === 'absent_leave' ||
                isShiftRuleActive(entry.dateKey, config);
              const isAbsentLop = Boolean(
                entry.isLopDay ||
                  (entry.derivedCharge?.chargeKind === 'absent_leave' && entry.derivedCharge.lopPortion > 0),
              );
              const absentLopAmt =
                isAbsentLop && typeof dayRate === 'number' && dayRate > 0 ? Math.round(dayRate) : null;
              return (
                <>
                  <div className="m-row-between">
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                      <StatusChip
                        label={
                          isAbsentLike
                            ? shiftActiveAbsent
                              ? 'Absent · counted as leave'
                              : 'Absent'
                            : entry.kind === 'weekly_off'
                              ? 'Weekly off'
                              : 'Scheduled'
                        }
                        tone={isAbsentLike ? (shiftActiveAbsent ? (isAbsentLop ? 'red' : 'indigo') : 'red') : 'grey'}
                      />
                      {isAbsentLike && shiftActiveAbsent && (
                        <StatusChip
                          label={isAbsentLop ? 'LOP 1.0' : 'Leave 1.0'}
                          tone={isAbsentLop ? 'red' : 'indigo'}
                        />
                      )}
                    </div>
                    <span style={{ fontSize: 12, color: 'var(--ta-m-muted)' }}>{entry.shiftLabel}</span>
                  </div>

                  {isAbsentLike && shiftActiveAbsent && (
                    <div className="m-grid-3">
                      <StatTile label="Check-in" value="—" tone="neutral" />
                      <StatTile label="Check-out" value="—" tone="neutral" />
                      <StatTile label="Counted" value="—" tone="neutral" />
                    </div>
                  )}

                  {isAbsentLike && shiftActiveAbsent ? (
                    <div
                      className={`m-att-result-card ${isAbsentLop ? 'is-red' : 'is-purple'}`}
                      data-testid="day-detail-absent-card"
                    >
                      <strong>{isAbsentLop ? '1 day LOP' : '1 day from your leave balance'}</strong>
                      <p>
                        No check-in, so this day is 1 day leave from your leave balance. If your balance runs out, the missing part becomes LOP. Wrong? Ask your admin to correct it.
                        {absentLopAmt !== null && (
                          <>
                            {' '}About <strong>{formatInr(absentLopAmt)}</strong> less pay this month.{' '}
                            <Link to="/employee/salary" className="m-att-result-link">
                              View Salary
                            </Link>
                          </>
                        )}
                      </p>
                    </div>
                  ) : (
                    <div className="m-card" style={{ padding: 12 }}>
                      <p style={{ margin: 0, fontSize: 13, color: 'var(--ta-m-muted)' }}>No clock-in recorded</p>
                    </div>
                  )}

                  {isAbsentLike && !correctionMode && (
                    <button type="button" className="m-pill-btn primary" onClick={startCorrection}>
                      Request correction
                    </button>
                  )}
                </>
              );
            })()}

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
                <button
                  type="button"
                  className="m-pill-btn"
                  onClick={() => setCorrectionForKey(openInCorrectionMode ? '__cancelled__' : null)}
                >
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
      {profile && (
        <CancelLeaveSheet
          open={cancellingLeave !== null}
          record={cancellingLeave}
          availableBalance={balanceAvailable}
          lastClosedMonth={config.lastClosedMonth}
          actorUid={profile.uid}
          onClose={() => setCancellingLeave(null)}
          onCancelled={() => {
            setCancellingLeave(null);
            onClose();
          }}
        />
      )}
    </BottomSheet>
  );
}
