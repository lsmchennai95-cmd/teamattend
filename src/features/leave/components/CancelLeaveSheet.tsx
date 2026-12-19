import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Alert } from '@/components/feedback/Alert';
import { BottomSheet, StatusChip } from '@/components/mobile';
import { useToast } from '@/contexts/toastContext';
import {
  CANCEL_REASON_MAX,
  CANCEL_REASON_MIN,
  computeRefundablePaidDays,
  validateCancelReason,
} from '@/lib/leaveRules';
import { setAppInteractionBusy } from '@/services/pwa/appUpdateStore';
import { cancelLeaveRequest } from '@/services/supabase/leave.service';
import type { WithId } from '@/services/supabase/realtime';
import type { LeaveRecord } from '@/types';
import { formatDate } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';

const PRESET_REASONS = ['Plan changed', 'Work priority', 'Health', 'Other'] as const;

const fmtDays = (n: number) => {
  const clean = Math.round(n * 100) / 100;
  return Number.isInteger(clean) ? String(clean) : String(clean);
};

export function CancelLeaveSheet({
  open,
  record,
  availableBalance,
  lastClosedMonth,
  actorUid,
  unlockCheckInToday = false,
  onClose,
  onCancelled,
}: {
  open: boolean;
  record: WithId<LeaveRecord> | null;
  availableBalance: number | null;
  lastClosedMonth: string;
  actorUid: string;
  unlockCheckInToday?: boolean;
  onClose: () => void;
  onCancelled?: () => void;
}) {
  const { notify } = useToast();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setAppInteractionBusy('cancel-leave', busy);
    return () => setAppInteractionBusy('cancel-leave', false);
  }, [busy]);

  useEffect(() => {
    if (open) {
      setReason('');
      setError(null);
    }
  }, [open, record?.id]);

  const trimmedLen = reason.trim().length;
  const reasonValid = trimmedLen >= CANCEL_REASON_MIN && trimmedLen <= CANCEL_REASON_MAX;

  const details = useMemo(() => {
    if (!record) return null;
    const range =
      record.endDate !== record.startDate
        ? `${formatDate(record.startDate, 'ddd, D MMM')} – ${formatDate(record.endDate, 'ddd, D MMM YYYY')}`
        : formatDate(record.startDate, 'ddd, D MMM YYYY');
    const modeLabel =
      record.leaveType === 'Half Day'
        ? record.session === 'pm'
          ? 'Afternoon (Half day)'
          : 'Morning (Half day)'
        : `${fmtDays(record.duration)} ${record.duration === 1 ? 'day' : 'days'}`;
    const refundablePaid = computeRefundablePaidDays(record);
    const hasLop = (record.lopDays ?? 0) > 0 || refundablePaid < record.duration;
    return { range, modeLabel, refundablePaid, hasLop };
  }, [record]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!record) return;
    const problem = validateCancelReason(reason);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await cancelLeaveRequest(record.id, reason, actorUid, lastClosedMonth);
      notify(unlockCheckInToday ? 'Leave cancelled. Check-in is open now.' : 'Leave cancelled');
      onCancelled?.();
      onClose();
    } catch (err) {
      setError(toErrorMessage(err, 'Could not cancel leave request.'));
    } finally {
      setBusy(false);
    }
  };

  const refundText = useMemo(() => {
    if (!details) return null;
    if (unlockCheckInToday) {
      if (details.refundablePaid <= 0) {
        return 'Check-in unlocks after you cancel.';
      }
      const returned = details.refundablePaid;
      const returnWord = returned === 1 ? 'day is' : 'days are';
      return `Check-in unlocks after you cancel. Your ${fmtDays(returned)} ${returnWord} returned to your balance.`;
    }
    if (details.refundablePaid <= 0) return null;
    const returned = details.refundablePaid;
    const returnWord = returned === 1 ? 'day returns' : 'days return';
    if (availableBalance === null) {
      return `${fmtDays(returned)} ${returnWord} to your balance.`;
    }
    const nextBalance = Math.round((availableBalance + returned) * 100) / 100;
    const leftWord = nextBalance === 1 ? 'day' : 'days';
    return `${fmtDays(returned)} ${returnWord} to your balance. You will have ${fmtDays(nextBalance)} ${leftWord} left.`;
  }, [details, availableBalance, unlockCheckInToday]);

  return (
    <BottomSheet
      open={open && record !== null}
      title={unlockCheckInToday ? "Cancel today's leave?" : 'Cancel leave'}
      subtitle={
        unlockCheckInToday
          ? 'Cancelling returns today to a normal working shift'
          : 'Release these leave dates back to your schedule'
      }
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <button type="button" className="m-pill-btn" onClick={onClose} disabled={busy}>
            Keep leave
          </button>
          <button
            type="submit"
            form="m-cancel-leave-form"
            className="m-pill-btn is-danger-fill"
            disabled={busy || !reasonValid}
            data-testid="confirm-cancel-leave-btn"
          >
            {busy ? 'Cancelling…' : 'Cancel leave'}
          </button>
        </>
      }
    >
      {record && details && (
        <form id="m-cancel-leave-form" className="m-stack" onSubmit={submit}>
          <div className="m-leave-summary-box" data-testid="cancel-leave-details">
            <div className="m-row-between">
              <strong style={{ fontSize: 15 }}>
                {record.leaveTypeName || record.leaveType} · {fmtDays(record.duration)}{' '}
                {record.duration === 1 ? 'day' : 'days'}
              </strong>
              {details.hasLop && <StatusChip label="LOP" tone="red" />}
            </div>
            <div style={{ fontSize: 13, color: '#475569' }}>{details.range}</div>
            <div style={{ fontSize: 12, color: '#64748b' }}>{details.modeLabel}</div>
          </div>

          <div className="m-stack" style={{ gap: 8 }}>
            <span className="m-field-label">Quick reason</span>
            <div className="m-leave-reason-chips" role="group" aria-label="Quick cancellation reasons">
              {PRESET_REASONS.map((chip) => {
                const active = reason.trim() === chip;
                return (
                  <button
                    key={chip}
                    type="button"
                    className={`m-leave-reason-chip ${active ? 'is-active' : ''}`}
                    onClick={() => {
                      setReason(chip);
                      setError(null);
                    }}
                  >
                    {chip}
                  </button>
                );
              })}
            </div>
          </div>

          <label className="m-field">
            <span className="m-row-between" style={{ width: '100%' }}>
              <span>Reason for cancelling</span>
              <span className="m-leave-char-counter" data-testid="cancel-reason-counter">
                {trimmedLen} / {CANCEL_REASON_MAX}
              </span>
            </span>
            <textarea
              rows={3}
              maxLength={CANCEL_REASON_MAX}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Explain why you want to cancel (at least 3 characters)"
              required
              data-testid="cancel-reason-input"
            />
          </label>

          {refundText && (
            <div className="m-leave-refund-note" data-testid="cancel-refund-note">
              {refundText}
            </div>
          )}

          {error && <Alert tone="error">{error}</Alert>}
        </form>
      )}
    </BottomSheet>
  );
}
