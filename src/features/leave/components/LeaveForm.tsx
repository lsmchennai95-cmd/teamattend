import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowRight, Leaf, ShieldCheck } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { Card } from '@/components/ui/Card';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useEmployeePolicy } from '@/features/policies/hooks/useEmployeePolicy';
import { useLeaveBalance } from '@/features/ledger/hooks/useLeaveBalance';
import { useActiveLeaveTypes } from '../hooks/useLeave';
import type { LeaveType, UserProfile } from '@/types';
import { monthOfKey } from '@/lib/time';
import { toErrorMessage } from '@/utils/errors';
import { previewLeave, submitLeaveRequest } from '@/services/supabase/leave.service';

const LEAVE_TYPES: LeaveType[] = ['Full Day', 'Half Day', 'Multiple Days'];

/** Employee leave request form. Counts working days only (Sundays and, per policy, holidays are skipped). */
export function LeaveForm({ profile, today }: { profile: UserProfile; today: string }) {
  const { config, holidays } = useOfficeConfig();
  const leaveTypes = useActiveLeaveTypes();
  const [leaveTypeId, setLeaveTypeId] = useState('');
  const [type, setType] = useState<LeaveType>('Full Day');
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [session, setSession] = useState<'am' | 'pm'>('am');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const balance = useLeaveBalance(profile);
  const policy = useEmployeePolicy(profile, monthOfKey(start || today));
  const excludeHolidays = policy.resolved?.version.excludeHolidaysFromLeave ?? true;
  const ctx = { config, holidays, excludeHolidays };

  useEffect(() => {
    if (!leaveTypeId && leaveTypes.data.length > 0) {
      const def = leaveTypes.data.find((t) => t.code === 'annual') ?? leaveTypes.data[0];
      if (def) setLeaveTypeId(def.id);
    }
  }, [leaveTypeId, leaveTypes.data]);

  const selectedCategory = leaveTypes.data.find((t) => t.id === leaveTypeId);
  const availableModes = useMemo(
    () => (selectedCategory?.allowHalfDay === false ? LEAVE_TYPES.filter((m) => m !== 'Half Day') : LEAVE_TYPES),
    [selectedCategory],
  );
  useEffect(() => {
    if (!availableModes.includes(type)) setType('Full Day');
  }, [availableModes, type]);

  const preview = useMemo(() => {
    try {
      const plan = previewLeave(
        { type, startDate: start, endDate: end, reason },
        { config, holidays, excludeHolidays },
      );
      return { text: `${plan.duration} day${plan.duration === 1 ? '' : 's'} of leave`, duration: plan.duration, error: null };
    } catch (err) {
      return { text: null, duration: 0, error: toErrorMessage(err) };
    }
  }, [type, start, end, reason, config, holidays, excludeHolidays]);

  const available = balance.balance?.balance ?? null;
  const countsTowardBalance = selectedCategory?.countsTowardBalance !== false;
  const insufficientBalanceError =
    countsTowardBalance &&
    available !== null &&
    !preview.error &&
    preview.duration > available
      ? `Insufficient leave balance: ${Number.isInteger(available) ? available : available.toFixed(1)} day(s) available, ${preview.duration} day(s) requested.`
      : null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    if (insufficientBalanceError) {
      setMessage({ tone: 'error', text: insufficientBalanceError });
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
            type,
            leaveTypeId: leaveTypeId || undefined,
            startDate: start,
            endDate: end,
            reason,
            session: type === 'Half Day' ? session : undefined,
          },
        },
        ctx,
      );
      setReason('');
      setMessage({ tone: 'success', text: 'Leave request submitted for admin approval.' });
    } catch (err) {
      setMessage({ tone: 'error', text: toErrorMessage(err, 'Could not record leave.') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="Leave details"
      subtitle="Enter the dates and a short reason."
      className="leave-form-card"
      action={
        <div className="round-icon purple">
          <Leaf size={17} />
        </div>
      }
    >
      <form className="leave-form" onSubmit={submit}>
        <div className="form-two">
          {leaveTypes.data.length > 0 && (
            <label>
              Leave category
              <select value={leaveTypeId} onChange={(e) => setLeaveTypeId(e.target.value)}>
                {leaveTypes.data.map((lt) => (
                  <option key={lt.id} value={lt.id}>
                    {lt.name}
                    {lt.countsTowardBalance ? '' : ' (Unpaid)'}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Duration
            <select value={type} onChange={(e) => setType(e.target.value as LeaveType)}>
              {availableModes.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label>
            Start date
            <input
              type="date"
              value={start}
              onChange={(e) => {
                setStart(e.target.value);
                if (type !== 'Multiple Days') setEnd(e.target.value);
              }}
              required
            />
          </label>
        </div>
        {type === 'Multiple Days' && (
          <label>
            End date
            <input type="date" min={start} value={end} onChange={(e) => setEnd(e.target.value)} required />
          </label>
        )}
        {type === 'Half Day' && (
          <label>
            Session
            <select value={session} onChange={(e) => setSession(e.target.value as 'am' | 'pm')}>
              <option value="am">Morning</option>
              <option value="pm">Afternoon</option>
            </select>
          </label>
        )}
        <label>
          Reason
          <textarea
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={300}
            placeholder="Add a brief note (optional)"
          />
        </label>
        <p className="leave-footnote" aria-live="polite">
          {insufficientBalanceError ?? preview.text ?? preview.error}
        </p>
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        <button className="btn primary" disabled={busy || preview.error !== null || Boolean(insufficientBalanceError)}>
          {busy ? 'Submitting…' : 'Submit leave request'}
          <ArrowRight size={15} />
        </button>
      </form>
      <div className="leave-footnote">
        <ShieldCheck size={14} /> Sundays{excludeHolidays ? ' and holidays' : ''} are not counted. Your leave record is
        visible to you and authorized admins.
      </div>
    </Card>
  );
}
