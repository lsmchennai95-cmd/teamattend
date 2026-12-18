import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Alert } from '@/components/feedback/Alert';
import { BottomSheet } from '@/components/mobile';
import { useToast } from '@/contexts/toastContext';
import { useActiveLeaveTypes } from '@/features/leave/hooks/useLeave';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import { useEmployeePolicy } from '@/features/policies/hooks/useEmployeePolicy';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { monthOfKey } from '@/lib/time';
import { previewLeave, submitLeaveRequest } from '@/services/supabase/leave.service';
import { setAppInteractionBusy } from '@/services/pwa/appUpdateStore';
import type { LeaveType, UserProfile } from '@/types';
import { toErrorMessage } from '@/utils/errors';

const formatDays = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

export function ApplyLeaveSheet({
  open,
  onClose,
  profile,
  today,
}: {
  open: boolean;
  onClose: () => void;
  profile: UserProfile;
  today: string;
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

  const policy = useEmployeePolicy(profile, monthOfKey(startDate || today));
  const excludeHolidays = policy.resolved?.version.excludeHolidaysFromLeave ?? true;

  useEffect(() => {
    if (!leaveTypeId && leaveTypes.data.length > 0) {
      const def = leaveTypes.data.find((t) => t.code === 'annual') ?? leaveTypes.data[0];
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
      const plan = previewLeave(
        { type: effectiveType, startDate, endDate: halfDay ? startDate : endDate, reason },
        { config, holidays, excludeHolidays },
      );
      return { duration: plan.duration, error: null as string | null };
    } catch (err) {
      return { duration: 0, error: toErrorMessage(err) };
    }
  }, [effectiveType, startDate, endDate, halfDay, reason, config, holidays, excludeHolidays]);

  const available = balance.balance?.balance ?? null;
  const countsTowardBalance = selectedCategory?.countsTowardBalance !== false;
  const insufficientBalanceError =
    countsTowardBalance &&
    available !== null &&
    !preview.error &&
    preview.duration > available
      ? `Insufficient leave balance: ${formatDays(available)} day${available === 1 ? '' : 's'} available, ${formatDays(preview.duration)} day${preview.duration === 1 ? '' : 's'} requested.`
      : null;
  const balanceAfter = available !== null ? available - (countsTowardBalance ? preview.duration : 0) : null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!config.employeesCanRecordOwnLeave) {
      setError('Leave requests are recorded by your administrator.');
      return;
    }
    if (insufficientBalanceError) {
      setError(insufficientBalanceError);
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
      notify('Leave request submitted for approval.');
      setReason('');
      onClose();
    } catch (err) {
      setError(toErrorMessage(err, 'Could not submit leave request.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      title="Apply for leave"
      subtitle="Working days exclude Sundays and configured holidays."
      onClose={onClose}
      footer={
        <>
          <button type="button" className="m-pill-btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="submit"
            form="m-apply-leave-form"
            className="m-pill-btn primary"
            disabled={busy || !config.employeesCanRecordOwnLeave || Boolean(preview.error) || Boolean(insufficientBalanceError)}
          >
            {busy ? 'Submitting…' : 'Submit'}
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
          <select value={leaveTypeId} onChange={(e) => setLeaveTypeId(e.target.value)}>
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
              value={startDate}
              onChange={(e) => {
                const v = e.target.value;
                setStartDate(v);
                if (endDate < v || halfDay) setEndDate(v);
              }}
              required
            />
          </label>
          <label className="m-field">
            To
            <input
              type="date"
              value={halfDay ? startDate : endDate}
              min={startDate}
              disabled={halfDay}
              onChange={(e) => setEndDate(e.target.value)}
              required
            />
          </label>
        </div>

        {allowHalf && (
          <label className="m-toggle-row">
            <span>Half-day leave</span>
            <input
              type="checkbox"
              checked={halfDay}
              onChange={(e) => {
                const next = e.target.checked;
                setHalfDay(next);
                if (next) setEndDate(startDate);
              }}
            />
          </label>
        )}

        {halfDay && allowHalf && (
          <label className="m-field">
            Session
            <select value={session} onChange={(e) => setSession(e.target.value as 'am' | 'pm')}>
              <option value="am">First half (AM)</option>
              <option value="pm">Second half (PM)</option>
            </select>
          </label>
        )}

        <div className="m-card" style={{ padding: 12 }}>
          <div className="m-row-between">
            <span style={{ fontSize: 13, color: 'var(--ta-m-muted)' }}>Days requested / Balance after</span>
            <strong style={{ fontSize: 14 }}>
              {preview.error
                ? '—'
                : `${formatDays(preview.duration)}d / ${balanceAfter !== null ? `${formatDays(balanceAfter)}d` : '—'}`}
            </strong>
          </div>
          {preview.error && (
            <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--ta-m-red-fg)' }}>{preview.error}</p>
          )}
          {insufficientBalanceError && (
            <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--ta-m-red-fg)' }}>
              {insufficientBalanceError}
            </p>
          )}
        </div>

        <label className="m-field">
          Reason
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Brief reason for your leave request"
            maxLength={300}
            required
          />
        </label>

        {error && <Alert tone="error">{error}</Alert>}
      </form>
    </BottomSheet>
  );
}
