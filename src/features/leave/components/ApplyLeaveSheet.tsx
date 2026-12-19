import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { BottomSheet } from '@/components/mobile';
import { useToast } from '@/contexts/toastContext';
import { useActiveLeaveTypes } from '@/features/leave/hooks/useLeave';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import { useEmployeePolicy } from '@/features/policies/hooks/useEmployeePolicy';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import {
  ALLOW_BACKDATE_DAYS,
  assertEmployeeStartDateAllowed,
  planLeave,
  previewLopSplit,
} from '@/lib/leaveRules';
import { addDays, monthOfKey } from '@/lib/time';
import { setAppInteractionBusy } from '@/services/pwa/appUpdateStore';
import { submitLeaveRequest } from '@/services/supabase/leave.service';
import type { LeaveType, UserProfile } from '@/types';
import { toErrorMessage } from '@/utils/errors';

const formatDays = (n: number) => {
  const clean = Math.round(n * 100) / 100;
  return Number.isInteger(clean) ? String(clean) : String(clean);
};

export function ApplyLeaveSheet({
  open,
  onClose,
  profile,
  today,
  onApplied,
}: {
  open: boolean;
  onClose: () => void;
  profile: UserProfile;
  today: string;
  onApplied?: () => void;
}) {
  const { notify } = useToast();
  const { config, holidays } = useOfficeConfig();
  const leaveTypes = useActiveLeaveTypes();
  const balance = useLeaveBalance(profile);
  const [leaveTypeId, setLeaveTypeId] = useState('');
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [halfDay, setHalfDay] = useState(false);
  const [session, setSession] = useState<'am' | 'pm'>('am');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setAppInteractionBusy('apply-leave', busy);
    return () => setAppInteractionBusy('apply-leave', false);
  }, [busy]);

  useEffect(() => {
    if (open) {
      setError(null);
      setStartDate((prev) => (prev < today ? today : prev));
      setEndDate((prev) => (prev < today ? today : prev));
    }
  }, [open, today]);

  const policy = useEmployeePolicy(profile, monthOfKey(startDate || today));
  const excludeHolidays = policy.resolved?.version.excludeHolidaysFromLeave ?? true;
  const minAllowedDate = useMemo(() => addDays(today, -ALLOW_BACKDATE_DAYS), [today]);

  useEffect(() => {
    if (!leaveTypeId && leaveTypes.data.length > 0) {
      const def =
        leaveTypes.data.find((t) => t.code === 'casual') ??
        leaveTypes.data.find((t) => t.code === 'annual') ??
        leaveTypes.data[0];
      if (def) setLeaveTypeId(def.id);
    }
  }, [leaveTypeId, leaveTypes.data]);

  const selectedCategory = leaveTypes.data.find((t) => t.id === leaveTypeId);
  const allowHalf = selectedCategory?.allowHalfDay !== false;
  useEffect(() => {
    if (!allowHalf && halfDay) setHalfDay(false);
  }, [allowHalf, halfDay]);

  const effectiveType: LeaveType = halfDay
    ? 'Half Day'
    : endDate && startDate && endDate > startDate
      ? 'Multiple Days'
      : 'Full Day';

  const preview = useMemo(() => {
    try {
      assertEmployeeStartDateAllowed(startDate, today, false);
      const plan = planLeave(
        { type: effectiveType, startDate, endDate: halfDay ? startDate : endDate, excludeHolidays },
        config,
        holidays,
      );
      return { days: plan.days, duration: plan.duration, error: null as string | null };
    } catch (err) {
      return { days: [] as Array<{ date: string; portion: number }>, duration: 0, error: toErrorMessage(err) };
    }
  }, [effectiveType, startDate, endDate, halfDay, today, excludeHolidays, config, holidays]);

  const available = balance.balance?.balance ?? null;
  const countsTowardBalance = selectedCategory?.countsTowardBalance !== false;
  const lopSplit = useMemo(
    () =>
      previewLopSplit({
        days: preview.days,
        available,
        countsTowardBalance,
      }),
    [preview.days, available, countsTowardBalance],
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!config.employeesCanRecordOwnLeave) {
      setError('Leave requests are recorded by your administrator.');
      return;
    }
    setBusy(true);
    try {
      await submitLeaveRequest(
        {
          employeeUid: profile.uid,
          employeeRecordId: profile.employeeRecordId,
          actorUid: profile.uid,
          byAdmin: false,
          input: {
            type: effectiveType,
            leaveTypeId: leaveTypeId || undefined,
            startDate,
            endDate: halfDay ? startDate : endDate,
            reason,
            session: halfDay ? session : undefined,
          },
        },
        { config, holidays, excludeHolidays },
      );
      notify('Leave applied');
      setReason('');
      onApplied?.();
      onClose();
    } catch (err) {
      setError(toErrorMessage(err, 'Could not apply leave.'));
    } finally {
      setBusy(false);
    }
  };

  const buttonLabel = busy ? 'Applying…' : lopSplit.hasLop ? 'Submit as LOP' : 'Apply leave';

  return (
    <BottomSheet
      open={open}
      title="Apply for leave"
      subtitle="Working days exclude Sundays and configured holidays."
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <button type="button" className="m-pill-btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="submit"
            form="m-apply-leave-form"
            className="m-pill-btn primary"
            disabled={busy || !config.employeesCanRecordOwnLeave || Boolean(preview.error)}
            data-testid="submit-apply-leave-btn"
          >
            {buttonLabel}
          </button>
        </>
      }
    >
      <form id="m-apply-leave-form" className="m-stack" onSubmit={submit}>
        {!config.employeesCanRecordOwnLeave && (
          <div className="m-info-banner">Your administrator records leave for your workspace.</div>
        )}

        <label className="m-field">
          Leave type
          <select value={leaveTypeId} onChange={(e) => setLeaveTypeId(e.target.value)} data-testid="apply-leave-type">
            {leaveTypes.data.length === 0 && <option value="">Standard Leave</option>}
            {leaveTypes.data.map((lt) => (
              <option key={lt.id} value={lt.id}>
                {lt.name}
              </option>
            ))}
          </select>
        </label>

        <div className="m-grid-2">
          <label className="m-field">
            From
            <input
              type="date"
              min={minAllowedDate}
              value={startDate}
              onChange={(e) => {
                const v = e.target.value;
                setStartDate(v);
                if (endDate < v || halfDay) setEndDate(v);
              }}
              required
              data-testid="apply-leave-from"
            />
          </label>
          <label className="m-field">
            To
            <input
              type="date"
              value={halfDay ? startDate : endDate}
              min={startDate || minAllowedDate}
              disabled={halfDay}
              onChange={(e) => setEndDate(e.target.value)}
              required
              data-testid="apply-leave-to"
            />
          </label>
        </div>

        <div className="m-segmented" role="group" aria-label="Leave duration">
          <button
            type="button"
            className={`m-seg-btn ${!halfDay ? 'is-active' : ''}`}
            onClick={() => setHalfDay(false)}
          >
            Full day
          </button>
          <button
            type="button"
            className={`m-seg-btn ${halfDay ? 'is-active' : ''}`}
            disabled={!allowHalf}
            onClick={() => {
              setHalfDay(true);
              setEndDate(startDate);
            }}
          >
            Half day
          </button>
        </div>

        {halfDay && allowHalf && (
          <div className="m-segmented" role="group" aria-label="Half-day session">
            <button
              type="button"
              className={`m-seg-btn ${session === 'am' ? 'is-active' : ''}`}
              onClick={() => setSession('am')}
            >
              Morning
            </button>
            <button
              type="button"
              className={`m-seg-btn ${session === 'pm' ? 'is-active' : ''}`}
              onClick={() => setSession('pm')}
            >
              Afternoon
            </button>
          </div>
        )}

        <label className="m-field">
          Reason
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Brief note (optional)"
            maxLength={300}
            data-testid="apply-leave-reason"
          />
        </label>

        <div className="m-leave-summary-box" data-testid="apply-leave-summary">
          <div className="m-row-between">
            <span style={{ fontSize: 13, color: '#64748b' }}>Days</span>
            <strong style={{ fontSize: 14 }}>
              {preview.error
                ? '—'
                : `${formatDays(preview.duration)} ${preview.duration === 1 ? 'day' : 'days'}`}
            </strong>
          </div>
          <div className="m-row-between">
            <span style={{ fontSize: 13, color: '#64748b' }}>Balance after applying</span>
            <strong style={{ fontSize: 14 }}>
              {preview.error || lopSplit.balanceAfter === null
                ? '—'
                : `${formatDays(lopSplit.balanceAfter)} ${lopSplit.balanceAfter === 1 ? 'day' : 'days'}`}
            </strong>
          </div>
          {preview.error && (
            <p style={{ margin: '4px 0 0', fontSize: 12, color: '#b91c1c' }}>{preview.error}</p>
          )}
        </div>

        {!preview.error && lopSplit.hasLop && (
          <div className="m-leave-lop-warning" role="status" data-testid="apply-leave-lop-warning">
            {countsTowardBalance && lopSplit.paidDays > 0 ? (
              <>
                <strong>Loss of Pay (LOP) split:</strong> {formatDays(lopSplit.paidDays)} paid{' '}
                {lopSplit.paidDays === 1 ? 'day' : 'days'} + {formatDays(lopSplit.lopDays)}{' '}
                {lopSplit.lopDays === 1 ? 'day' : 'days'} LOP (beyond available balance).
              </>
            ) : (
              <>
                <strong>Loss of Pay (LOP):</strong> {formatDays(lopSplit.lopDays)}{' '}
                {lopSplit.lopDays === 1 ? 'day' : 'days'} will be applied as unpaid LOP.
              </>
            )}
          </div>
        )}

        <div className="m-leave-instant-note">
          <CheckCircle2 size={16} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            No approval needed. Your leave is applied instantly and shows in your calendar. Your manager is
            notified.
          </span>
        </div>

        {error && <Alert tone="error">{error}</Alert>}
      </form>
    </BottomSheet>
  );
}
