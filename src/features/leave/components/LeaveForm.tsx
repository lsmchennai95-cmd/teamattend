import { useMemo, useState, type FormEvent } from 'react';
import { ArrowRight, Leaf, ShieldCheck } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { Card } from '@/components/ui/Card';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import { useEmployeePolicy } from '@/features/policies/hooks/useEmployeePolicy';
import type { LeaveType, UserProfile } from '@/types';
import { monthOfKey } from '@/lib/time';
import { toErrorMessage } from '@/utils/errors';
import { previewLeave, recordLeave } from '../services/leaveRecordService';

const LEAVE_TYPES: LeaveType[] = ['Full Day', 'Half Day', 'Multiple Days'];

/** Employee self-entry of leave. Counts working days only (Sundays and, per policy, holidays are skipped). */
export function LeaveForm({ profile, today }: { profile: UserProfile; today: string }) {
  const { config, holidays } = useOfficeConfig();
  const [type, setType] = useState<LeaveType>('Full Day');
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [session, setSession] = useState<'am' | 'pm'>('am');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const policy = useEmployeePolicy(profile, monthOfKey(start || today));
  const excludeHolidays = policy.resolved?.version.excludeHolidaysFromLeave ?? true;
  const ctx = { config, holidays, excludeHolidays };

  const preview = useMemo(() => {
    try {
      const plan = previewLeave(
        { type, startDate: start, endDate: end, reason },
        { config, holidays, excludeHolidays },
      );
      return { text: `${plan.duration} day${plan.duration === 1 ? '' : 's'} of leave`, error: null };
    } catch (err) {
      return { text: null, error: toErrorMessage(err) };
    }
  }, [type, start, end, reason, config, holidays, excludeHolidays]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    setBusy(true);
    try {
      await recordLeave(
        {
          employeeUid: profile.uid,
          actorUid: profile.uid,
          byAdmin: false,
          input: { type, startDate: start, endDate: end, reason, session: type === 'Half Day' ? session : undefined },
        },
        ctx,
      );
      setReason('');
      setMessage({ tone: 'success', text: 'Leave recorded. Your entry is available in leave history.' });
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
          <label>
            Leave type
            <select value={type} onChange={(e) => setType(e.target.value as LeaveType)}>
              {LEAVE_TYPES.map((t) => (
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
          {preview.text ?? preview.error}
        </p>
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        <button className="btn primary" disabled={busy || preview.error !== null}>
          {busy ? 'Saving…' : 'Record leave'}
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
