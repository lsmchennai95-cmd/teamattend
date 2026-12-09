import { useState, type FormEvent } from 'react';
import { ArrowRight, Leaf, ShieldCheck } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { Card } from '@/components/ui/Card';
import type { LeaveType } from '@/types';
import { toErrorMessage } from '@/utils/errors';
import { recordLeave } from '../services/leaveRecordService';

const LEAVE_TYPES: LeaveType[] = ['Full Day', 'Half Day', 'Multiple Days'];

export function LeaveForm({ uid, today }: { uid: string; today: string }) {
  const [type, setType] = useState<LeaveType>('Full Day');
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    if (type === 'Multiple Days' && end < start)
      return setMessage({ tone: 'error', text: 'End date must be on or after start date.' });
    setBusy(true);
    try {
      await recordLeave(uid, { type, startDate: start, endDate: end, reason });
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
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        <button className="btn primary" disabled={busy}>
          {busy ? 'Saving…' : 'Record leave'}
          <ArrowRight size={15} />
        </button>
      </form>
      <div className="leave-footnote">
        <ShieldCheck size={14} /> Your leave record is visible to you and authorized admins.
      </div>
    </Card>
  );
}
