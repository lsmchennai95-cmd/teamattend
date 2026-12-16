import { useState, type FormEvent } from 'react';
import { ClipboardCheck } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { BottomSheet, StatTile, StatusChip } from '@/components/mobile';
import { useToast } from '@/contexts/toastContext';
import { formatHHmm, istMinutesOfDay, weekdayOfKey } from '@/lib/time';
import { DEFAULT_OFFICE_CONFIG, type OfficeConfig } from '@/lib/officeSettings';
import { formatDate, formatDuration, formatTime, toJsDate } from '@/utils/date';
import type { MobileCalendarDayEntry } from '../utils/mobileCalendarMap';

const fmtDays = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

function to12Hour(hhmm: string): string {
  const [hRaw, mRaw] = hhmm.split(':').map(Number);
  const period = hRaw >= 12 ? 'PM' : 'AM';
  const h12 = hRaw % 12 === 0 ? 12 : hRaw % 12;
  return `${h12}:${String(mRaw).padStart(2, '0')} ${period}`;
}

export function DayDetailSheet({
  entry,
  open,
  onClose,
  balanceAvailable,
  config = DEFAULT_OFFICE_CONFIG,
}: {
  entry: MobileCalendarDayEntry | null;
  open: boolean;
  onClose: () => void;
  balanceAvailable: number | null;
  config?: OfficeConfig;
}) {
  const { notify } = useToast();
  const [correctionForKey, setCorrectionForKey] = useState<string | null>(null);
  const [reqClockIn, setReqClockIn] = useState('10:00');
  const [reqClockOut, setReqClockOut] = useState('19:00');
  const [reqReason, setReqReason] = useState('');
  const [feedbackText, setFeedbackText] = useState<{ dateKey: string; text: string } | null>(null);

  const correctionMode = Boolean(entry && correctionForKey === entry.dateKey);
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
      title={entry ? formatDate(entry.dateKey, 'dddd, D MMMM YYYY') : 'Day details'}
      subtitle="IST office calendar"
      onClose={handleClose}
    >
      {entry && (
        <div className="m-stack">
          {entry.kind === 'holiday' && entry.holiday && (
            <>
              <div className="m-row-between">
                <strong style={{ fontSize: 16 }}>{entry.holiday.name}</strong>
                <span
                  className={`m-chip ${
                    entry.holiday.holidayType === 'company' ? 'tone-teal' : 'tone-pink'
                  }`}
                >
                  {entry.holiday.holidayType === 'company' ? 'Company holiday' : 'Government holiday'}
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

          {entry.kind === 'leave' && entry.leave && (
            <>
              <div className="m-row-between">
                <strong style={{ fontSize: 16 }}>
                  {entry.leave.leaveTypeName || entry.leave.leaveType}
                </strong>
                <StatusChip label={entry.leave.status === 'pending' ? 'Pending' : 'Approved'} />
              </div>
              <div className="m-list-card">
                <div className="m-list-row">
                  <div className="m-list-row-body">
                    <div className="m-list-row-title">Duration</div>
                    <div className="m-list-row-sub">
                      {fmtDays(entry.leave.duration)} day{entry.leave.duration === 1 ? '' : 's'}
                    </div>
                  </div>
                </div>
                <div className="m-list-row">
                  <div className="m-list-row-body">
                    <div className="m-list-row-title">Approver</div>
                    <div className="m-list-row-sub">
                      {entry.leave.status === 'pending'
                        ? 'Pending review'
                        : entry.leave.reviewedBy
                          ? 'Administrator'
                          : 'Workspace admin'}
                    </div>
                  </div>
                </div>
                <div className="m-list-row">
                  <div className="m-list-row-body">
                    <div className="m-list-row-title">Reason</div>
                    <div className="m-list-row-sub">{entry.leave.reason || '—'}</div>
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

          {entry.kind === 'worked' && entry.attendance && (() => {
            const isAuto = Boolean(entry.attendance.autoCheckedOut || entry.attendance.checkOutSource === 'auto');
            const isFlaggedOpen = !entry.attendance.clockOutAt && entry.attendance.status === 'Incomplete';
            const isSaturday = weekdayOfKey(entry.dateKey) === 6;
            const defaultCutoff = isSaturday
              ? config.autoCheckoutSaturday || '15:10'
              : config.autoCheckoutWeekday || '19:10';
            return (
              <>
                <div className="m-row-between">
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    <StatusChip
                      label={entry.isLate ? `Late (+${entry.lateMinutes}m)` : entry.summaryLabel}
                      tone={entry.isLate || isFlaggedOpen ? 'amber' : 'green'}
                    />
                    {isAuto && <StatusChip label="Auto check-out" tone="amber" />}
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--ta-m-muted)' }}>{entry.shiftLabel}</span>
                </div>
                <div className="m-grid-3">
                  <StatTile label="Check-in" value={formatTime(entry.attendance.clockInAt)} tone="green" />
                  <StatTile
                    label="Check-out"
                    value={entry.attendance.clockOutAt ? formatTime(entry.attendance.clockOutAt) : '—:—'}
                    tone={isAuto ? 'amber' : 'indigo'}
                  />
                  <StatTile
                    label="Total hours"
                    value={entry.workingMinutes ? formatDuration(entry.workingMinutes) : '—:—'}
                    tone="blue"
                  />
                </div>
                {isAuto && (
                  <div className="m-checkin-auto-box" role="note">
                    <p>
                      You did not check out, so the system set it to the{' '}
                      {isSaturday ? 'Saturday' : 'weekday'} default of <b>{to12Hour(defaultCutoff)}</b>. Ask your
                      admin if your real time was different.
                    </p>
                  </div>
                )}
                {isFlaggedOpen && (
                  <div className="m-checkin-auto-box" role="note">
                    <p>
                      You checked in after the auto check-out cutoff, so this record stayed open and needs admin
                      correction.
                    </p>
                  </div>
                )}
                {!correctionMode && (
                  <button type="button" className="m-pill-btn" onClick={startCorrection}>
                    Request correction
                  </button>
                )}
              </>
            );
          })()}

          {(entry.kind === 'absent' || entry.kind === 'weekly_off' || entry.kind === 'future') && (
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
                <button type="button" className="m-pill-btn" onClick={() => setCorrectionForKey(null)}>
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
  );
}
