import { useState, type FormEvent } from 'react';
import { ClipboardCheck } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { BottomSheet, StatTile, StatusChip } from '@/components/mobile';
import { useToast } from '@/contexts/toastContext';
import { useSession } from '@/features/auth/hooks/useSession';
import { CancelLeaveSheet } from '@/features/leave/components/CancelLeaveSheet';
import { PastLeaveCancelNotice } from '@/features/leave/components/PastLeaveCancelNotice';
import { canCancelLeaveOnDate, isPastLeaveCancelLocked } from '@/lib/leaveRules';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useOfficeToday } from '@/hooks/useOfficeToday';
import { formatHHmm, istMinutesOfDay } from '@/lib/time';
import type { WithId } from '@/services/supabase/realtime';
import type { LeaveRecord, TamilCalendarDay } from '@/types';
import { formatDate, formatDateTime, formatDuration, formatTime, toJsDate } from '@/utils/date';
import { formatDerivedChargeSummaryLine } from '@/lib/traineeLeave';
import type { MobileCalendarDayEntry } from '../utils/mobileCalendarMap';

const fmtDays = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

export function DayDetailSheet({
  entry,
  open,
  onClose,
  balanceAvailable,
  policySummary,
  openInCorrectionMode = false,
  tamilDay = null,
  showTamilCalendar = true,
}: {
  entry: MobileCalendarDayEntry | null;
  open: boolean;
  onClose: () => void;
  balanceAvailable: number | null;
  policySummary?: { name: string; monthlyCredit: number; carryForwardEnabled: boolean } | null;
  openInCorrectionMode?: boolean;
  tamilDay?: TamilCalendarDay | null;
  showTamilCalendar?: boolean;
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

          {entry.derivedCharge && (() => {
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
            const isLateHalfDay = entry.halfDayVisual === 'late_and_half';
            const isPresentHalfLeave = entry.halfDayVisual === 'approved_half';
            const isHalfDayPresentOnly = entry.halfDayVisual === 'half_day_present';
            const isHalfLeave = isLateHalfDay || isPresentHalfLeave;
            const leaveStatusText = entry.leave?.status === 'pending' ? 'Pending' : 'Approved';
            const statusLabel = isLateHalfDay
              ? `Late + half day leave${entry.lateMinutes > 0 ? ` (+${entry.lateMinutes}m)` : ''}`
              : isPresentHalfLeave
                ? 'Present + half day leave'
                : isHalfDayPresentOnly
                  ? 'Half day present only'
                  : entry.isLate
                    ? `Late (+${entry.lateMinutes}m)`
                    : entry.summaryLabel;
            const statusSwatchClass = isLateHalfDay
              ? 'sq-late-half-day'
              : isPresentHalfLeave
                ? 'sq-half-day'
                : isHalfDayPresentOnly
                  ? 'sq-half-day-present'
                  : null;
            return (
              <>
                <div className="m-row-between">
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    {statusSwatchClass ? (
                      <span
                        className="m-chip m-day-detail-half-chip"
                        data-testid="day-detail-halfday-badge"
                      >
                        <i className={`m-att-legend-sq ${statusSwatchClass}`} aria-hidden="true" />
                        <span>{statusLabel}</span>
                      </span>
                    ) : (
                      <StatusChip
                        label={statusLabel}
                        tone={entry.isLate ? 'late' : isFlaggedOpen ? 'amber' : 'green'}
                      />
                    )}
                    {entry.isLopDay && <StatusChip label="LOP" tone="red" />}
                    {isEdited && <StatusChip label="Edited" tone="indigo" />}
                    {isAuto && <StatusChip label="Auto check-out" tone="amber" />}
                  </div>
                </div>
                {entry.isLopDay && (
                  <Alert tone="error">
                    Leave balance was finished, so this day is Loss of Pay.
                  </Alert>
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
                    label="Total"
                    value={entry.workingMinutes ? formatDuration(entry.workingMinutes) : '—:—'}
                    tone="blue"
                  />
                </div>
                {isHalfLeave && entry.leave && (
                  <div className="m-list-card">
                    <div className="m-list-row">
                      <div className="m-list-row-body">
                        <div className="m-list-row-title">
                          {entry.leave.leaveTypeName || entry.leave.leaveType}
                        </div>
                        <div className="m-list-row-sub">
                          Half day leave, {entry.leaveSessionLabel || 'morning or afternoon'},{' '}
                          {entry.leave.status === 'approved' || entry.leave.status === 'recorded'
                            ? 'Applied'
                            : leaveStatusText}
                        </div>
                      </div>
                    </div>
                  </div>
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

          {(entry.kind === 'absent' || entry.kind === 'weekly_off' || entry.kind === 'future') && !entry.derivedCharge && (
            <>
              <div className="m-row-between">
                <StatusChip
                  label={
                    entry.kind === 'absent'
                      ? 'Absent'
                      : entry.kind === 'weekly_off'
                        ? 'Weekly off'
                        : 'Scheduled'
                  }
                  tone={entry.kind === 'absent' ? 'red' : 'grey'}
                />
                <span style={{ fontSize: 12, color: 'var(--ta-m-muted)' }}>{entry.shiftLabel}</span>
              </div>
              <div className="m-card" style={{ padding: 12 }}>
                <p style={{ margin: 0, fontSize: 13, color: 'var(--ta-m-muted)' }}>No clock-in recorded</p>
              </div>
              {entry.kind === 'absent' && !correctionMode && (
                <button type="button" className="m-pill-btn" onClick={startCorrection}>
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
